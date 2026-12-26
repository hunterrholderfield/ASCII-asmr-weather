'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, ipcMain, nativeTheme, session } = require('electron');
const { getWeather, searchPlaces } = require('./weather');

const INDEX_FILE = path.join(__dirname, '..', 'renderer', 'index.html');
const INDEX_URL = pathToFileURL(INDEX_FILE).href;
const BACKGROUND = '#05080a';
const isMac = process.platform === 'darwin';

// The app was called ASCII Rain until 1.2.0. Where that version left its settings
// (the chosen city, color, volume), keep using them rather than start afresh.
// The folder is only looked at, never moved, so going back to an old version still works.
const OLD_USER_DATA = path.join(app.getPath('appData'), 'ASCII Rain');
if (fs.existsSync(OLD_USER_DATA)) app.setPath('userData', OLD_USER_DATA);

// The only addresses the app ever contacts, and only from the main process.
const WEATHER_URLS = [
  'https://api.open-meteo.com/v1/forecast?*',
  'https://geocoding-api.open-meteo.com/v1/search?*',
];
const MIN_REQUEST_GAP_MS = 1000;

let mainWindow = null;
let weatherSession = null;
let lastRequestAt = 0;

// The rain sound starts as soon as the window opens.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => lockDown(contents));
  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(() => {
    nativeTheme.themeSource = 'dark';
    if (process.platform === 'win32') app.setAppUserModelId('io.github.asciirain.app');
    Menu.setApplicationMenu(isMac ? macMenu() : null);
    lockDownSession(session.defaultSession);
    weatherSession = createWeatherSession();
    registerIpc();
    createWindow();
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 360,
    minHeight: 280,
    title: 'ASCII Seasons & Weather',
    show: false,
    backgroundColor: BACKGROUND,
    // Windows and macOS take the icon from the application itself.
    ...(process.platform === 'linux' && {
      icon: path.join(__dirname, '..', '..', 'build', 'icons', '256x256.png'),
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Set here rather than with app.enableSandbox(), which would undo the
      // AppImage's --no-sandbox fallback on systems that restrict the sandbox.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      // Hidden windows stop drawing. Web Audio renders on its own thread and
      // audible pages are exempt from heavy timer throttling, so sound goes on.
      backgroundThrottling: true,
    },
  });

  const win = mainWindow;
  const sendFullscreen = (value) => {
    if (!win.isDestroyed()) win.webContents.send('desktop:fullscreen-changed', value);
  };
  win.once('ready-to-show', () => win.show());
  win.on('enter-full-screen', () => sendFullscreen(true));
  win.on('leave-full-screen', () => sendFullscreen(false));
  win.on('closed', () => {
    mainWindow = null;
  });
  win.loadFile(INDEX_FILE);
}

// Only our own page, in the top frame of our own window, may use the IPC API.
function isTrustedSender(event) {
  const frame = event.senderFrame;
  return Boolean(
    mainWindow &&
      frame &&
      event.sender === mainWindow.webContents &&
      frame === mainWindow.webContents.mainFrame &&
      frame.url.split(/[?#]/)[0] === INDEX_URL
  );
}

function registerIpc() {
  ipcMain.handle('desktop:toggle-fullscreen', (event) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender');
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });
  // The page cannot reach the network. It asks here, and gets back only checked values.
  const fetch = (url, options) => weatherSession.fetch(url, { ...options, redirect: 'error' });
  const tooSoon = () => {
    const now = Date.now();
    if (now - lastRequestAt < MIN_REQUEST_GAP_MS) return true;
    lastRequestAt = now;
    return false;
  };
  ipcMain.handle('weather:get', (event, place) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender');
    if (tooSoon()) return { ok: false, place: null, reason: 'offline' };
    // The time zone is read on every call: it changes when the computer travels.
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return getWeather({ timeZone, place, fetch });
  });
  ipcMain.handle('weather:search', (event, query) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender');
    if (tooSoon()) return { ok: false, reason: 'offline' };
    return searchPlaces({ query, fetch });
  });
  ipcMain.on('desktop:quit', (event) => {
    if (isTrustedSender(event)) app.quit();
  });
}

function lockDown(contents) {
  const deny = (event) => event.preventDefault();
  contents.on('will-navigate', deny);
  contents.on('will-frame-navigate', deny);
  contents.on('will-redirect', deny);
  contents.on('will-attach-webview', deny);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function lockDownSession(ses) {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  // Without the next two lines Chromium downloads a spelling dictionary on
  // Windows and Linux.
  ses.setSpellCheckerEnabled(false);
  if (!isMac) ses.setSpellCheckerLanguages([]);
  // The page never needs the network, so refuse every request from it. The
  // weather is fetched by the main process in a session of its own.
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true })
  );
}

// A session used for nothing but the weather: kept in memory only, so no
// cookies or cache reach the disk, and closed to every other address.
function createWeatherSession() {
  const ses = session.fromPartition('weather', { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // As in lockDownSession: or every new session downloads a spelling dictionary.
  ses.setSpellCheckerEnabled(false);
  if (!isMac) ses.setSpellCheckerLanguages([]);
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !WEATHER_URLS.some((pattern) => details.url.startsWith(pattern.slice(0, -1))) });
  });
  return ses;
}

function macMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]);
}
