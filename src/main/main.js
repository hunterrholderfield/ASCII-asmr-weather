'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, ipcMain, nativeTheme, session } = require('electron');

const INDEX_FILE = path.join(__dirname, '..', 'renderer', 'index.html');
const INDEX_URL = pathToFileURL(INDEX_FILE).href;
const BACKGROUND = '#05080a';
const isMac = process.platform === 'darwin';

let mainWindow = null;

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
    title: 'ASCII Rain',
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
  // The app is fully offline. Without the next two lines Chromium downloads a
  // spelling dictionary on Windows and Linux.
  ses.setSpellCheckerEnabled(false);
  if (!isMac) ses.setSpellCheckerLanguages([]);
  // The page never needs the network either, so refuse every request from it.
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true })
  );
}

function macMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]);
}
