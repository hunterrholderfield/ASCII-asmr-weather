'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /** Resolves to the state being switched to. */
  toggleFullscreen: () => ipcRenderer.invoke('desktop:toggle-fullscreen'),
  quit: () => ipcRenderer.send('desktop:quit'),
  /** Calls cb(isFullscreen) on every change. Returns an unsubscribe function. */
  onFullscreenChange: (cb) => {
    const listener = (_event, value) => cb(Boolean(value));
    ipcRenderer.on('desktop:fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('desktop:fullscreen-changed', listener);
  },
});
