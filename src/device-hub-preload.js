'use strict';
const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  for (const button of document.querySelectorAll('button[data-action]')) {
    button.addEventListener('click', () => ipcRenderer.send('automation:hub-action', button.dataset.action));
  }
});
