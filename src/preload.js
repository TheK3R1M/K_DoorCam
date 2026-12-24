'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kamera', {
  state: () => ipcRenderer.invoke('state'),
  onState: (f) => ipcRenderer.on('state', (_e, s) => f(s)),
  onEvent: (f) => ipcRenderer.on('event', (_e, name, data) => f(name, data)),
  act: (name, data) => ipcRenderer.invoke('act', name, data),
});
