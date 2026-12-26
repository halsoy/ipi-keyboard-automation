'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { app,BrowserWindow,session }=require('electron');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ipi-backup-startup-'));
app.setPath('userData',directory);process.env.IPI_DUAL_DEVICE_TEST='1';
fs.mkdirSync(path.join(directory,'offline-backup'),{recursive:true});
fs.writeFileSync(path.join(directory,'offline-backup/settings.json'),JSON.stringify({enabled:true}));
const rules={enabled:false,rules:[{processName:'editor.exe',profile:'Work'}],minimizeToTray:true,launchAtLogin:false};
fs.writeFileSync(path.join(directory,'automation.json'),JSON.stringify(rules));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate){for(let i=0;i<320;i++){if(await predicate())return;await pause(25)}throw new Error('Backup startup condition timed out')}
const deadline=setTimeout(()=>{console.error('BACKUP_STARTUP_TEST timeout');app.exit(1)},20000);
app.whenReady().then(async()=>{
  for(const kind of ['keyboard','mouse']) {
    const ses=session.fromPartition('persist:ipi-'+kind);
    ses.fetch=async request=>{
      const url=new URL(request.url);
      if(url.pathname.endsWith('.js'))return new Response(`
        const listeners=[];
        const device={ID:1,type:${JSON.stringify(kind)},name:'IPI test device',online:false,opened:false,device:{opened:false}};
        const store={devices:[device],activeDeviceId:1,switchDevice(){},$subscribe:callback=>{listeners.push(callback);return()=>{}}};
        document.querySelector('#app').__vue_app__={config:{globalProperties:{$pinia:{_s:new Map([['devices',store]])},$router:{beforeEach(){}}}}};
        document.querySelector('#controls').innerHTML=${JSON.stringify(kind==='keyboard'?'<button data-slot="profile-trigger">Normal</button>':'<aside class="left-menu-bar"><ul><li class="el-menu-item">Normal</li></ul></aside>')};
        setTimeout(()=>{device.online=true;device.opened=true;device.device.opened=true;listeners.forEach(callback=>callback())},2500);
      `,{headers:{'content-type':'text/javascript'}});
      return new Response(`<!doctype html><html><body><div id="app"></div><div id="controls"></div><script type="module" src="/assets/${kind}.js"></script></body></html>`,{headers:{'content-type':'text/html'}});
    };
  }
  require('../src/main');
  const saved=kind=>path.join(directory,'offline-backup',kind,'current.json');
  await until(()=>BrowserWindow.getAllWindows().some(window=>window.getTitle().includes('Hazi II X')));
  await pause(1400);
  assert.equal(fs.existsSync(saved('keyboard')),false,'Visible profile controls alone must not qualify an offline connection as a working backup');
  assert.equal(fs.existsSync(saved('mouse')),false);
  await until(()=>fs.existsSync(saved('keyboard'))&&fs.existsSync(saved('mouse')));
  for(const kind of ['keyboard','mouse']) {
    const manifest=JSON.parse(fs.readFileSync(saved(kind),'utf8'));
    assert.ok(manifest.entries.some(entry=>entry.url.endsWith('/assets/'+kind+'.js')));
  }
  const hub=BrowserWindow.getAllWindows().find(window=>window.getTitle()==='IPI — My devices');
  const ui=script=>hub.webContents.executeJavaScript(script);
  await until(async()=>!hub.webContents.isLoading()&&await ui('document.querySelector("#offline-enabled").checked'));
  await ui('document.querySelector("#offline-enabled").click()');
  await until(()=>JSON.parse(fs.readFileSync(path.join(directory,'offline-backup/settings.json'),'utf8')).enabled===false);
  for(const kind of ['keyboard','mouse'])assert.equal(await session.fromPartition('persist:ipi-'+kind).protocol.isProtocolHandled('https'),false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory,'automation.json'),'utf8')).rules,rules.rules);
  assert.equal(BrowserWindow.getAllWindows().length,3,'Backups must not create additional device clients');
  clearTimeout(deadline);console.log('BACKUP_STARTUP_TEST=passed: real main integration, wait for connected hardware state, readiness events, two saved snapshots, persistent opt-out, retained rules, no duplicate clients');app.exit(0);
}).catch(async error=>{
  console.error(error);
  for(const window of BrowserWindow.getAllWindows()) {
    console.error(window.getTitle(),await window.webContents.executeJavaScript(`JSON.stringify({url:location.href,device:document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s.get('devices').devices,retained:window.__ipiRetainedDevice})`).catch(()=>''));
  }
  app.exit(1);
});
