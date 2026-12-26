'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /** Resolves to the state being switched to. */
  toggleFullscreen: () => ipcRenderer.invoke('desktop:toggle-fullscreen'),
  quit: () => ipcRenderer.send('desktop:quit'),
  /** Current weather for `place` ({ name, latitude, longitude }) or, without one, the time zone. */
  getWeather: (place) => ipcRenderer.invoke('weather:get', place ?? null),
  /** Cities matching a name. */
  searchPlaces: (query) => ipcRenderer.invoke('weather:search', String(query)),
  /** Calls cb(isFullscreen) on every change. Returns an unsubscribe function. */
  onFullscreenChange: (cb) => {
    const listener = (_event, value) => cb(Boolean(value));
    ipcRenderer.on('desktop:fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('desktop:fullscreen-changed', listener);
  },
});
