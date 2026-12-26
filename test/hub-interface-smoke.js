'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { app,BrowserWindow,ipcMain,nativeTheme }=require('electron');
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'ipi-hub-ui-')));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate){for(let i=0;i<100;i++){if(await predicate())return;await pause(30)}throw new Error('Hub interface condition timed out')}
const deadline=setTimeout(()=>{console.error('HUB_INTERFACE_TEST timeout');app.exit(1)},20000);
const output=path.join(__dirname,'../.cache/ui-preview');
const offline={enabled:false,devices:['keyboard','mouse'].map(kind=>({kind,mode:'live',savedAt:null,resources:0,preparing:false,error:null}))};
const groups=[{kind:'keyboard',status:'ready',devices:[{id:'1',name:'QBZ75',connected:true,active:true,connection:'wired',battery:null}]},
  {kind:'mouse',status:'ready',devices:[{id:'2',name:'雾-IPI-2.4G',connected:true,active:true,connection:'wireless',battery:77},{id:'3',name:'雾-IPI-有线',connected:false,connection:'wired',battery:null}]}];
app.whenReady().then(async()=>{
  nativeTheme.themeSource='dark';
  const view=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,preload:path.join(__dirname,'../src/device-hub-preload.js')}});
  const settings=[];
  ipcMain.handle('automation:hub-request',(event,request)=>{
    assert.equal(event.sender,view.webContents);
    if(request.action==='devices')return groups;
    if(request.action==='app-info')return {version:'test',offline};
    if(request.action==='offline'){
      settings.push(request.value);
      offline.enabled=request.value===true || request.value==='refresh';
      for(const device of offline.devices){device.savedAt=offline.enabled?'2026-12-25T12:00:00Z':request.value==='clear'?null:device.savedAt;device.preparing=false;}
      return offline;
    }
  });
  await view.loadFile(path.join(__dirname,'../src/device-hub.html'));
  const ui=script=>view.webContents.executeJavaScript(script);
  await until(async()=>await ui('document.querySelector("main").getAttribute("aria-busy")==="false"'));
  assert.equal(await ui('document.querySelector("#offline-enabled").checked'),false);
  await ui('document.querySelector("#offline-enabled").click()');
  await until(async()=>await ui('document.querySelector("#backup-summary").textContent.includes("2 of 2")'));
  assert.deepEqual(settings,[true]);
  await ui('document.querySelector("#backup-clear").click()');
  await until(async()=>await ui('document.querySelector("#offline-enabled").checked===false'));
  assert.deepEqual(settings,[true,'clear']);
  fs.mkdirSync(output,{recursive:true});
  const capture=async name=>{
    await ui('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    fs.writeFileSync(path.join(output,name+'.png'),(await view.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
  };
  await capture('hub-dark');
  await ui('document.querySelector("#about").click()');
  assert.equal(await ui('document.querySelector("#about-dialog").open'),true);
  assert.match(await ui('document.querySelector("#about-dialog").innerText'),/Made by halsoy/);
  await capture('hub-about');
  await ui('document.querySelector("#about-close").click()');
  nativeTheme.themeSource='light';await pause(100);await capture('hub-light');
  view.setSize(680,700);await pause(100);
  assert.equal(await ui('document.body.scrollWidth<=innerWidth'),true,'Narrow layout must not scroll horizontally');
  const about=await ui('(()=>{const r=document.querySelector("#about").getBoundingClientRect();return {right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight}})()');
  assert.ok(about.right<=about.width && about.bottom<=about.height,'About must stay visible at the bottom right');
  await capture('hub-narrow');
  clearTimeout(deadline);console.log('HUB_INTERFACE_TEST=passed: opt-in/delete controls, halsoy About, dark/light rendering, narrow layout, footer placement');app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
