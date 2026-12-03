const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('app:version'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onMaximizedChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, isMaximized) => callback(Boolean(isMaximized));
    ipcRenderer.on('window:maximized-changed', listener);
    return () => ipcRenderer.removeListener('window:maximized-changed', listener);
  },
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  deviceSecurity: {
    check: (payload) => ipcRenderer.invoke('device-security:check', payload),
    verifyPin: (payload) => ipcRenderer.invoke('device-security:verify-pin', payload),
    enrollPin: (payload) => ipcRenderer.invoke('device-security:enroll-pin', payload),
    list: (payload) => ipcRenderer.invoke('device-security:list', payload),
    revoke: (payload) => ipcRenderer.invoke('device-security:revoke', payload),
  },
  license: {
    status: (payload) => ipcRenderer.invoke('license:status', payload),
    activate: (payload) => ipcRenderer.invoke('license:activate', payload),
    heartbeat: (payload) => ipcRenderer.invoke('license:heartbeat', payload),
    transfer: (payload) => ipcRenderer.invoke('license:transfer', payload),
    clearCache: (payload) => ipcRenderer.invoke('license:clear-cache', payload),
  },
  updater: {
    download: (payload) => ipcRenderer.invoke('updater:download', payload),
    cancelDownload: () => ipcRenderer.invoke('updater:cancel-download'),
    installAndRestart: (payload) => ipcRenderer.invoke('updater:install-and-restart', payload),
    openReleaseUrl: (url) => ipcRenderer.invoke('updater:open-release-url', url),
    onProgress: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on('updater:download-progress', listener);
      return () => ipcRenderer.removeListener('updater:download-progress', listener);
    },
  },
});
