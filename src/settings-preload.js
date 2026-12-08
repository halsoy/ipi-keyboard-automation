'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('automationAPI', {
  getState: () => ipcRenderer.invoke('automation:get-state'),
  save: (config) => ipcRenderer.invoke('automation:save', config),
  getProcesses: () => ipcRenderer.invoke('automation:get-processes'),
  getProfiles: () => ipcRenderer.invoke('automation:get-profiles'),
  browseExecutable: () => ipcRenderer.invoke('automation:browse-executable'),
  getTheme: () => ipcRenderer.invoke('automation:get-theme'),
  onTheme: (callback) => {
    const listener = (_event, theme) => callback(theme);
    ipcRenderer.on('automation:theme', listener);
    return () => ipcRenderer.removeListener('automation:theme', listener);
  },
  refresh: () => ipcRenderer.invoke('automation:refresh'),
  onStatus: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('automation:status', listener);
    return () => ipcRenderer.removeListener('automation:status', listener);
  }
});
