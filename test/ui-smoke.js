'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { normalizeConfig } = require('../src/automation');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'ipi-ui-smoke-')));
const output = path.join(__dirname, '..', '.cache', 'ui-preview');
fs.mkdirSync(output, { recursive: true });
const deadline = setTimeout(() => { console.error('UI smoke test timed out'); app.exit(1); }, 20000);

app.whenReady().then(async () => {
  const isolatedSession = session.fromPartition('ipi-ui-fixture');
  await isolatedSession.protocol.handle('https', () => new Response(
    `<html class="dark"><body style="background:#09090b;color:#eee;font-family:Segoe UI;margin:0">
      <wujie-app></wujie-app><script>
      setTimeout(()=>{
        const root=document.querySelector('wujie-app').attachShadow({mode:'open'});
        root.innerHTML='<div style="height:50px;display:flex;justify-content:flex-end;align-items:center;padding:0 28px;border-bottom:1px solid #333"><div style="display:flex;align-items:center;margin-left:auto"><div class="aspect-square" style="width:36px;height:36px;display:flex;align-items:center;justify-content:center"><button id="theme-toggle" style="width:32px;height:32px;flex-shrink:0">☾</button></div><div class="aspect-square" style="width:36px;height:36px;display:flex;align-items:center;justify-content:center"><button style="width:32px;height:32px">文</button></div></div><button style="width:32px;height:32px">⚙</button></div>';
      },100);
      </script></body></html>`,
    { headers: { 'content-type': 'text/html' } }
  ));
  const configurator = new BrowserWindow({ show: false, width: 1440, height: 920,
    webPreferences: { session: isolatedSession, preload: path.join(__dirname, '../src/configurator-preload.js'), sandbox: true, contextIsolation: true }
  });
  let opened = 0;
  let theme = 'dark';
  ipcMain.on('automation:theme', (_event, value) => { theme = value; });
  ipcMain.on('automation:open-settings', (event) => {
    assert.equal(event.sender, configurator.webContents);
    assert.equal(event.senderFrame, configurator.webContents.mainFrame);
    opened += 1;
  });
  await configurator.loadURL('https://qbz.ipigame.cn/en-us');
  await new Promise(resolve => setTimeout(resolve, 1000));
  const launcher = await configurator.webContents.executeJavaScript(`(() => {
    const doc = document.querySelector('wujie-app').shadowRoot;
    const host = doc.querySelector('#ipi-wrapper-launcher');
    const rect = host.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width,
      nextIsTheme: Boolean(host.nextElementSibling.querySelector('#theme-toggle')),
      noOverlap: [...doc.querySelectorAll('button')].every(button=>{
        const box=button.getBoundingClientRect();
        return rect.right <= box.left || rect.left >= box.right || rect.bottom <= box.top || rect.top >= box.bottom;
      }),
      noLocalApi: !window.automationAPI && typeof require === 'undefined' };
  })()`);
  assert.ok(launcher.width > 100);
  assert.equal(launcher.noLocalApi, true);
  assert.equal(launcher.nextIsTheme, true);
  assert.equal(launcher.noOverlap, true, 'Launcher must not overlap IPI header controls');
  assert.ok(launcher.y < 60);
  // DevTools can reach our closed shadow root without exposing it to IPI scripts.
  configurator.webContents.debugger.attach('1.3');
  const { root } = await configurator.webContents.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
  const findButton = (node) => node.nodeName === 'BUTTON' && node.attributes?.includes('Open profile automation settings (Ctrl+Shift+P)') ? node :
    [...(node.children || []), ...(node.shadowRoots || [])].map(findButton).find(Boolean);
  const { object } = await configurator.webContents.debugger.sendCommand('DOM.resolveNode', { nodeId: findButton(root).nodeId });
  await configurator.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
    objectId: object.objectId, functionDeclaration: 'function() { this.click(); }'
  });
  configurator.webContents.debugger.detach();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(opened, 1);
  await configurator.reload();
  await new Promise((resolve) => configurator.webContents.once('did-finish-load', resolve));
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(await configurator.webContents.executeJavaScript('document.querySelector("wujie-app").shadowRoot.querySelectorAll("#ipi-wrapper-launcher").length'), 1);
  fs.writeFileSync(path.join(output, 'launcher.png'), (await configurator.webContents.capturePage()).toPNG());
  await configurator.webContents.executeJavaScript('document.documentElement.classList.remove("dark")');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(theme, 'light');
  assert.equal(await configurator.webContents.executeJavaScript('document.querySelector("wujie-app").shadowRoot.querySelector("#ipi-wrapper-launcher").dataset.theme'), 'light');

  let config = normalizeConfig({ enabled: true, rules: [{ processName: 'Wardogs.exe', profile: 'FPS' }] });
  let device = 'keyboard';
  let mouseConfig = { ...config, enabled: false, defaultProfile: '', rules: [] };
  const state = () => ({ config: device === 'mouse' ? mouseConfig : config, device, global: { launchAtLogin:false, minimizeToTray:true }, status: { state: 'active', message: 'Profile “FPS” is active.' } });
  ipcMain.handle('automation:get-state', state);
  ipcMain.handle('automation:select-device', (_event, value) => { device = value; return state(); });
  ipcMain.handle('automation:get-processes', () => ['Wardogs.exe']);
  ipcMain.handle('automation:get-profiles', () => ['Normal', 'FPS']);
  ipcMain.handle('automation:get-theme', () => 'dark');
  let browsed = 0;
  ipcMain.handle('automation:browse-executable', () => ++browsed === 1 ? 'Editor.exe' : null);
  ipcMain.handle('automation:save', (_event, value) => { if(device==='mouse')mouseConfig=value;else config=normalizeConfig(value); return state(); });
  const settings = new BrowserWindow({ show: false, width: 920, height: 1050,
    webPreferences: { preload: path.join(__dirname, '../src/settings-preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false }
  });
  await settings.loadFile(path.join(__dirname, '../src/settings.html'));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const checkLayout = () => settings.webContents.executeJavaScript(`({
    noOverflow: document.documentElement.scrollWidth <= innerWidth,
    rules: document.querySelectorAll('.rule').length,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  })`);
  assert.deepEqual(await checkLayout(), { noOverflow: true, rules: 1, accent: '#a28aff' });
  fs.writeFileSync(path.join(output, 'settings.png'), (await settings.webContents.capturePage()).toPNG());
  await settings.webContents.executeJavaScript('document.querySelector(".browse").click()');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await settings.webContents.executeJavaScript('document.querySelector(".process-name").value'), 'Editor.exe');
  await settings.webContents.executeJavaScript('document.querySelector(".browse").click()');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await settings.webContents.executeJavaScript('document.querySelector(".process-name").value'), 'Editor.exe');
  settings.webContents.send('automation:theme', 'light');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await settings.webContents.executeJavaScript('document.documentElement.dataset.theme'), 'light');
  assert.equal(await settings.webContents.executeJavaScript('getComputedStyle(document.body).backgroundColor'), 'rgb(245, 245, 248)');
  await settings.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  fs.writeFileSync(path.join(output, 'settings-light.png'), (await settings.webContents.capturePage()).toPNG());
  await settings.webContents.executeJavaScript(`document.querySelector('#activation-mode').value='running';document.querySelector('#save').click()`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(config.activationMode, 'running');
  await settings.webContents.executeJavaScript(`document.querySelector('#mouse-tab').click()`);
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await settings.webContents.executeJavaScript('document.querySelector(".profile-label").textContent'), 'Mouse profile');
  await settings.webContents.executeJavaScript(`document.querySelector('#default-profile').value='Mouse Normal';document.querySelector('#save').click()`);
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(mouseConfig.defaultProfile, 'Mouse Normal');
  assert.equal(config.rules[0].profile, 'FPS');
  await settings.webContents.executeJavaScript(`document.querySelector('#keyboard-tab').click()`);
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await settings.webContents.executeJavaScript('document.querySelector("#activation-mode").value'), 'running');
  settings.setSize(700, 780);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await checkLayout()).noOverflow, true);
  fs.writeFileSync(path.join(output, 'settings-narrow.png'), (await settings.webContents.capturePage()).toPNG());
  clearTimeout(deadline);
  console.log('UI_SMOKE_TEST=passed: header placement in delayed shadow root, launcher click, reload, API isolation, theme sync, browse/cancel, settings save, narrow layout');
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
