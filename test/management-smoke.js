'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const { app,BrowserWindow,session }=require('electron');
const { deviceSnapshot,selectDevice,manageDevice }=require('../src/device-management');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ipi-management-'));
app.setPath('userData',directory);process.env.IPI_DUAL_DEVICE_TEST='1';
fs.writeFileSync(path.join(directory,'automation.json'),JSON.stringify({enabled:false,rules:[],minimizeToTray:true,launchAtLogin:false}));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate){for(let i=0;i<180;i++){const value=await predicate();if(value)return value;await pause(50)}throw new Error('Management UI condition timed out')}
const deadline=setTimeout(()=>{console.error('MANAGEMENT_TEST timeout');app.exit(1)},30000);

function fixture(kind){return `<!doctype html><html class="dark"><body><div id="app"></div><wujie-app></wujie-app><script type="module">
  const kind=${JSON.stringify(kind)}, subscribers=[],guards=[];
  const rows=[{ID:1,type:kind,name:kind==='keyboard'?'QBZ75':'Hazi II X',connection:kind==='keyboard'?'wired':'wireless',opened:true,online:true,device:{opened:true},basics:{battery:79}},
    {ID:99,type:kind,name:'Remembered '+kind,connection:'wired',opened:false,online:false,device:{opened:false}}];
  window.entries=0;window.pairCalls=0;window.pairBehavior='success';window.selectCalls=0;
  const notify=()=>subscribers.forEach(callback=>callback());
  const store=window.fixtureStore={devices:rows,activeDeviceId:1,$subscribe:callback=>{subscribers.push(callback);return()=>{}},
    switchDevice:id=>{store.activeDeviceId=id;window.selectCalls++;notify()}};
  window.updateDevice=(id,change)=>{Object.assign(rows.find(row=>row.ID===id),change);notify()};
  const render=()=>{const old=document.querySelector('wujie-app'),host=document.createElement('wujie-app');old.replaceWith(host);
    if(kind==='keyboard'){host.attachShadow({mode:'open'}).innerHTML='<button data-slot="profile-trigger">Normal</button>'}
    else host.innerHTML='<aside class="left-menu-bar"><ul><li class="el-menu-item is-active">Normal</li></ul></aside>';
  };
  const router={beforeEach:callback=>guards.push(callback),push:async to=>{for(const guard of guards)if(await guard({path:'/en-us/container'})===false)return;render()}};
  document.querySelector('#app').__vue_app__={config:{globalProperties:{$pinia:{_s:new Map([['devices',store]])},$router:router}}};
  window.fixtureController={devices:{value:rows},requestDevice:async()=>{
    window.pairCalls++;await new Promise(resolve=>setTimeout(resolve,100));
    if(window.pairBehavior==='cancel')throw new Error('ERR_NO_DEVICE');
    rows.push({ID:2,type:kind,name:'Second '+kind,connection:'wired',opened:true,online:true,device:{opened:true}});notify();
  }};
  await import('/assets/useDevicesStore-fixture.js');
  const card=document.createElement('div');card.className='el-card cursor-pointer';card.style.cssText='width:200px;height:120px';
  card.innerHTML='<img class="'+(kind==='keyboard'?'w-auto':'')+'">';
  card.onclick=()=>{window.entries++;card.remove();render()};document.body.append(card);
</script></body></html>`}

app.whenReady().then(async()=>{
  for(const kind of ['keyboard','mouse'])await session.fromPartition('persist:ipi-'+kind).protocol.handle('https',request=>{
    const module=new URL(request.url).pathname.endsWith('.js');
    return new Response(module?'export const existingController=window.fixtureController;':fixture(kind),{headers:{'content-type':module?'text/javascript':'text/html'}});
  });
  require('../src/main');
  const keyboard=await until(()=>BrowserWindow.getAllWindows().find(window=>window.getTitle()==='IPI Keyboard'));
  const mouse=await until(()=>BrowserWindow.getAllWindows().find(window=>window.getTitle().includes('Hazi II X')));
  const hub=await until(()=>BrowserWindow.getAllWindows().find(window=>window.getTitle()==='IPI — My devices'));
  const ui=script=>hub.webContents.executeJavaScript(script);
  await until(async()=>!hub.webContents.isLoading()&&await ui('document.querySelector("main").getAttribute("aria-busy")==="false"'));
  // Exercise visible-window update behavior without showing an OS window.
  hub.isVisible=()=>true;
  await until(async()=>await keyboard.webContents.executeJavaScript('Boolean(window.__ipiRetainedDevice?.ready)'));
  await until(async()=>await mouse.webContents.executeJavaScript('Boolean(window.__ipiRetainedDevice?.ready)'));
  await hub.refreshDevices();
  await until(async()=>await ui('document.querySelectorAll("li[data-connected=true]").length===2'));
  assert.equal(await ui('document.querySelectorAll("li[data-connected=false] button:disabled").length'),2);
  assert.match(await ui('document.body.innerText'),/Hazi II X/);
  assert.match(await ui('document.body.innerText'),/79% battery/);
  assert.equal(await ui('document.querySelector("#offline-enabled").checked'),false,'Offline backup must be opt-in');
  await ui('document.querySelector("#about").click()');
  assert.equal(await ui('document.querySelector("#about-dialog").open'),true);
  assert.match(await ui('document.querySelector("#about-dialog").textContent'),/halsoy/);
  assert.match(await ui('document.querySelector("#about-dialog").textContent'),/Vibed with AI/);
  assert.doesNotMatch(await ui('document.querySelector("#about-dialog").textContent'),/Chris/);
  await ui('document.querySelector("#about-close").click()');
  const connections=[keyboard.webContents.id,mouse.webContents.id];
  const entries=await keyboard.webContents.executeJavaScript('window.entries');
  const count=BrowserWindow.getAllWindows().length;
  await ui('document.querySelector("#add-device").click()');
  assert.equal(await ui('document.querySelector("dialog").open'),true);
  await ui('document.querySelector("#cancel-add").click()');
  assert.equal(await mouse.webContents.executeJavaScript('window.pairCalls'),0);
  await ui('document.querySelector("[data-kind=mouse] [data-pair=mouse]").click()');
  await until(async()=>await ui('document.querySelector("#status").textContent.startsWith("Device authorized")'));
  assert.equal(await mouse.webContents.executeJavaScript('window.pairCalls'),1);
  await until(async()=>await ui('document.querySelector("[data-kind=mouse] .summary").textContent==="2 connected"'));
  assert.equal(await keyboard.webContents.executeJavaScript('window.entries'),entries,'Pairing must not reload the keyboard connection');
  assert.deepEqual([keyboard.webContents.id,mouse.webContents.id],connections);
  assert.equal(BrowserWindow.getAllWindows().length,count,'Adding a device must reuse the two hardware hosts');

  await keyboard.webContents.executeJavaScript('window.pairBehavior="cancel"');
  const before=await deviceSnapshot(keyboard.webContents,'keyboard');
  await ui('document.querySelector("[data-kind=keyboard] [data-pair=keyboard]").click()');
  await until(async()=>await ui('document.querySelector("#status").textContent==="No device was added."'));
  assert.deepEqual(await deviceSnapshot(keyboard.webContents,'keyboard'),before,'Canceled pairing must preserve existing device state');

  await mouse.webContents.executeJavaScript('window.updateDevice(1,{online:false})');
  await until(async()=>await ui('document.querySelector("[data-kind=mouse] .summary").textContent==="1 connected"'));
  assert.equal((await deviceSnapshot(mouse.webContents,'mouse')).devices.find(row=>row.id==='1').connected,false,'An open USB receiver must not make an offline mouse appear connected');
  assert.equal((await selectDevice(mouse.webContents,'1','mouse')).ok,false,'Offline devices must not be selectable');
  await ui('document.querySelector("[data-kind=mouse] li[data-connected=true] button").click()');
  await until(async()=>await mouse.webContents.executeJavaScript('window.fixtureStore.activeDeviceId===2'));
  assert.equal(await mouse.webContents.executeJavaScript('window.selectCalls'),1);
  await ui('document.querySelector("#refresh-devices").click()');
  assert.equal(await mouse.webContents.executeJavaScript('window.pairCalls'),1,'Refresh must not start another pairing operation');

  const engine={tickRunning:true,managementBusy:false,appliedProfile:'Normal'};
  let actionStarted=false;
  const operation=manageDevice(engine,async()=>{actionStarted=true;return {ok:false,canceled:true}});
  await pause(40);assert.equal(actionStarted,false,'Pairing must wait for an in-flight profile command');
  assert.equal((await manageDevice(engine,async()=>({ok:true}))).ok,false,'Overlapping device operations must be rejected');
  engine.tickRunning=false;await operation;
  assert.equal(engine.managementBusy,false);assert.equal(engine.appliedProfile,'Normal');
  assert.equal(await ui('document.querySelector("dialog").open'),false);
  fs.mkdirSync(path.join(__dirname,'../.cache/ui-preview'),{recursive:true});
  fs.writeFileSync(path.join(__dirname,'../.cache/ui-preview/device-management.png'),(await hub.webContents.capturePage()).toPNG());
  clearTimeout(deadline);
  console.log('MANAGEMENT_TEST=passed: real hub IPC, connected/offline status, battery, add/cancel, live store events, device selection, retained hosts, profile-command serialization');
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
