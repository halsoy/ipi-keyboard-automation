'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, session } = require('electron');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ipi-startup-'));
app.setPath('userData', directory);
process.env.IPI_DUAL_DEVICE_TEST = '1';
fs.writeFileSync(path.join(directory, 'automation.json'), JSON.stringify({ enabled:false, rules:[], launchAtLogin:false, minimizeToTray:true }));
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate) {
  for(let pass=0;pass<240;pass++) { const result=await predicate();if(result)return result;await pause(50); }
  throw new Error('Startup condition timed out');
}
const deadline=setTimeout(()=>{console.error('STARTUP_TEST timeout');app.exit(1)},30000);

function fixture(device) {
  return `<!doctype html><html><body><div id="app"></div><wujie-app></wujie-app><script>
    const guards=[];window.entries=0;
    document.querySelector('#app').__vue_app__={config:{globalProperties:{$router:{beforeEach:fn=>guards.push(fn)}}}};
    window.returnToDevices=async()=>{for(const guard of guards)if(await guard({path:'/en-us/devices'})===false)return false;throw new Error('Device would be unmounted')};
    ${device==='keyboard' ? "localStorage.setItem('saved-mouse-data','preserve this');" : ''}
    setTimeout(()=>{
      const card=document.createElement('div');card.className='el-card cursor-pointer';card.style.cssText='width:200px;height:120px';
      const image=document.createElement('img');image.className=${JSON.stringify(device==='keyboard'?'w-auto':'')};card.append(image);
      card.onclick=()=>{
        window.entries++;card.remove();history.replaceState(null,'','/en-us/container');
        const host=document.querySelector('wujie-app');
        ${device==='keyboard' ? `
          const root=host.attachShadow({mode:'open'});root.innerHTML='<button data-slot="profile-trigger" disabled>Normal</button>';
          setTimeout(()=>{root.querySelector('button').disabled=false},600);
        ` : `host.innerHTML='<aside class="left-menu-bar"><ul><li class="el-menu-item is-active">Mouse Normal</li></ul></aside>';`}
      };document.body.append(card);
    },${device==='keyboard'?6000:100});
  </script></body></html>`;
}

app.whenReady().then(async()=>{
  for(const device of ['keyboard','mouse']) {
    await session.fromPartition('persist:ipi-'+device).protocol.handle('https', request => {
      assert.equal(new URL(request.url).pathname, '/en-us/devices', 'Start from IPI’s device-list route, not a deep link or landing page');
      return new Response(fixture(device),{headers:{'content-type':'text/html'}});
    });
  }
  require('../src/main');
  const keyboard=await until(()=>BrowserWindow.getAllWindows().find(window=>window.getTitle()==='IPI Keyboard'));
  Menu.getApplicationMenu().items[0].submenu.items.find(item=>item.label==='Mouse configurator').click();
  const mouse=await until(()=>BrowserWindow.getAllWindows().find(window=>window.getTitle().includes('Hazi II X')));
  await until(async()=>await keyboard.webContents.executeJavaScript('Boolean(window.__ipiRetainedDevice?.ready) && !document.querySelector("wujie-app").shadowRoot.querySelector("button").disabled'));
  await until(async()=>await mouse.webContents.executeJavaScript('Boolean(window.__ipiRetainedDevice?.ready)'));
  assert.equal(await keyboard.webContents.executeJavaScript('window.entries'),1,'Slow keyboard discovery should initialize exactly once without opening its visible settings');
  assert.equal(await mouse.webContents.executeJavaScript('window.entries'),1);
  assert.equal(await mouse.webContents.executeJavaScript('localStorage.getItem("saved-mouse-data")'),'preserve this','Eager mouse startup must still migrate saved browser data');
  const ids=[keyboard,mouse].map(window=>window.webContents.id);
  for(const window of [keyboard,mouse]) {
    assert.equal(await window.webContents.executeJavaScript('window.returnToDevices()'),false);
    const priorURL=window.webContents.getURL();
    await window.webContents.executeJavaScript('location.href="https://qbz.ipigame.cn/en-us/devices"');
    await pause(150);
    assert.equal(window.webContents.getURL(),priorURL,'Full-page device-list navigation should retain the same connection too');
    assert.equal(await window.webContents.executeJavaScript('window.entries'),1);
  }
  assert.deepEqual([keyboard,mouse].map(window=>window.webContents.id),ids);
  assert.equal(BrowserWindow.getAllWindows().filter(window=>window.webContents.getURL().startsWith('https://')).length,2,'Only one live configurator per device');
  const chooser=BrowserWindow.getAllWindows().find(window=>window.getTitle()==='IPI — My devices');
  assert.ok(chooser);
  assert.ok(chooser.webContents.getURL().startsWith('file:'),'The chooser must not load another hardware client');
  clearTimeout(deadline);
  console.log('STARTUP_TEST=passed: delayed discovery, early mouse request, automatic keyboard initialization, saved-data migration, retained SPA/full-page navigation, exactly two device configurators');
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
