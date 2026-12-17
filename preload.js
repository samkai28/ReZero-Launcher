const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  getInit: () => ipcRenderer.invoke('get-init'),
  saveSettings: (data) => ipcRenderer.invoke('save-settings', data),
  launch: (data) => ipcRenderer.invoke('launch', data),
  minimize: () => ipcRenderer.send('window-minimize'),
  close: () => ipcRenderer.send('window-close'),
  onStatus: (cb) => ipcRenderer.on('status', (_e, payload) => cb(payload)),
  onLaunchState: (cb) => ipcRenderer.on('launch-state', (_e, payload) => cb(payload)),
  onLauncherUpdate: (cb) => ipcRenderer.on('launcher-update', (_e, payload) => cb(payload))
});


