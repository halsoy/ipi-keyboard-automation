'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { app,BrowserWindow,session }=require('electron');
const { OfflineBackup,eligible,dependencies }=require('../src/offline-backup');
const { loadConfigurator }=require('../src/configurator-load');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ipi-offline-'));
app.setPath('userData',directory);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate){for(let i=0;i<240;i++){const value=await predicate();if(value)return value;await pause(25)}throw new Error('Offline test condition timed out')}
const root='https://qbz.ipigame.cn/en-us/devices';
let live='a',failure=null,manager,window,phase='setup';
const calls=[];
function transport(_kind,request,signal){
  calls.push({url:request.url,method:request.method,origin:request.headers.get('origin')});
  if(failure==='network')return Promise.reject(new Error('Network offline'));
  if(failure==='timeout')return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('Timed out')),{once:true}));
  const url=new URL(request.url),headers={'access-control-allow-origin':'https://qbz.ipigame.cn'};
  if(url.hostname==='api.hubx.pro')return Promise.resolve(new Response(JSON.stringify(failure==='metadata'?{status:500,error:'Unavailable'}:{data:{label:live}}),{headers:{...headers,'content-type':'application/json'}}));
  if(url.pathname==='/en-us/devices') {
    if(failure==='body')return Promise.resolve(new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('<html>'));setTimeout(()=>controller.error(new Error('Connection interrupted')),10)}}),{headers:{'content-type':'text/html'}}));
    if(failure==='maintenance')return Promise.resolve(new Response('<html><body>Maintenance</body></html>',{headers:{'content-type':'text/html'}}));
    const body=`<!doctype html><html><head><link rel="stylesheet" href="/assets/style-${live}.css"></head><body><script type="module" src="/assets/index-${live}.js"></script></body></html>`;
    return Promise.resolve(new Response(body,{headers:{'content-type':'text/html'}}));
  }
  if(url.pathname.includes('index-')) {
    if(failure==='chunk')return Promise.resolve(new Response('Unavailable',{status:503}));
    if(failure==='asset-body')return Promise.resolve(new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('export const'));setTimeout(()=>controller.error(new Error('Asset interrupted')),10)}}),{headers:{'content-type':'text/javascript'}}));
    const code=`document.body.innerHTML='<button data-slot="profile-trigger">Working ${live}</button>';window.lazy=()=>import('./lazy-${live}.js');
      fetch('https://api.hubx.pro/v1/device/devices',{headers:{'X-Tenant-ID':'6'}}).then(r=>r.json()).then(data=>{window.metadata=data});`;
    return Promise.resolve(new Response(code,{headers:{'content-type':'text/javascript'}}));
  }
  if(url.pathname.includes('lazy-'))return Promise.resolve(new Response(`window.lazyExecuted=true;export const version='${live}';`,{headers:{'content-type':'text/javascript'}}));
  if(url.pathname.includes('style-'))return Promise.resolve(new Response('body{background:rgb(18,19,20)}',{headers:{'content-type':'text/css'}}));
  return Promise.resolve(new Response('Missing',{status:404}));
}
let replay=Promise.resolve();
const options={directory:path.join(directory,'backup'),transport,timeoutMs:100,settleMs:60,onFallback:()=>{
  replay=new Promise(resolve=>setTimeout(async()=>{
    if(!window.isDestroyed()){window.webContents.stop();await loadConfigurator(window,root)}resolve();
  },150));
}};
const deadline=setTimeout(()=>{console.error('OFFLINE_TEST timeout',phase,JSON.stringify(manager?.status()));app.exit(1)},30000);
async function load(kind='keyboard') {
  manager.beginLoad(kind);
  await loadConfigurator(window,root);
  await replay;
  await until(async()=>await window.webContents.executeJavaScript('Boolean(document.querySelector("[data-slot=profile-trigger]"))'));
}
app.whenReady().then(async()=>{
  const graph=dependencies(`import './real.js';const load=()=>import('./lazy.js');const deps=['./lazy-abcdef.css'];const example='/assets/theme.css';`,'https://qbz.ipigame.cn/keyboard/assets/main.js');
  assert.ok(graph.includes('https://qbz.ipigame.cn/keyboard/assets/lazy-abcdef.css'));
  assert.ok(!graph.includes('https://qbz.ipigame.cn/assets/theme.css'),'Example URLs are not required dependencies');
  const deviceSession=session.fromPartition('ipi-offline-fixture');
  manager=new OfflineBackup(options);
  manager.attach(deviceSession,'keyboard');
  assert.equal(manager.enabled,false,'Backup is opt-in');
  assert.equal(await deviceSession.protocol.isProtocolHandled('https'),false,'Live-only mode must not intercept HTTPS');
  await manager.setEnabled(true);
  phase='first snapshot';
  window=new BrowserWindow({show:false,webPreferences:{session:deviceSession,sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  await load();await until(async()=>await window.webContents.executeJavaScript('Boolean(window.metadata)'));
  assert.equal(await window.webContents.executeJavaScript('window.lazyExecuted'),undefined,'Priming must save modules without executing them');
  const nativeRequest=new Request('https://api.hubx.pro/v1/device/devices',{headers:{'X-Tenant-ID':'6'}});
  Object.defineProperty(nativeRequest,'initiatorOrigin',{value:'https://qbz.ipigame.cn'});
  await (await manager.handle('keyboard',nativeRequest)).text();
  assert.ok(calls.some(call=>call.url===nativeRequest.url && call.origin==='https://qbz.ipigame.cn'),'Forward IPI’s authentic origin for tenant identification');
  const otherRequest=new Request('https://api.hubx.pro/v1/device/devices');
  Object.defineProperty(otherRequest,'initiatorOrigin',{value:'https://example.com'});
  assert.equal(eligible(otherRequest),false,'Other origins must not receive the IPI backup');
  manager.markReady('keyboard');
  await until(()=>manager.states.get('keyboard').current);
  const first=manager.states.get('keyboard').current;
  assert.ok(first.entries.some(entry=>entry.url.includes('lazy-a.js')),'Unvisited lazy modules must be saved too');
  assert.ok(first.entries.some(entry=>entry.url.includes('api.hubx.pro')),'Device metadata must be saved');
  await window.webContents.executeJavaScript('localStorage.setItem("origin-check","unchanged")');

  await manager.close();manager=new OfflineBackup(options);manager.attach(deviceSession,'keyboard');
  phase='offline restart';
  failure='network';await load();
  assert.equal(manager.states.get('keyboard').mode,'offline');
  assert.equal(await window.webContents.executeJavaScript('document.querySelector("button").textContent'),'Working a');
  assert.equal(await window.webContents.executeJavaScript('isSecureContext && Boolean(navigator.hid)'),true,'Offline replay must retain HTTPS and WebHID');
  assert.equal(await window.webContents.executeJavaScript('localStorage.getItem("origin-check")'),'unchanged');
  assert.equal(await window.webContents.executeJavaScript('getComputedStyle(document.body).backgroundColor'),'rgb(18, 19, 20)');
  assert.equal(await window.webContents.executeJavaScript('window.lazy().then(module=>module.version)'),'a');
  assert.equal(await window.webContents.executeJavaScript('window.lazyExecuted'),true);
  await until(async()=>await window.webContents.executeJavaScript('window.metadata?.data?.label==="a"'));
  const beforePost=calls.length;
  await assert.rejects(manager.handle('keyboard',new Request('https://api.hubx.pro/v1/member/login',{method:'POST',body:'private'})));
  assert.equal(calls.length,beforePost+1,'POST must go live once; never be cached or replayed');
  assert.equal(eligible(new Request('https://hubx.pro/api/v1/firmware/fetch')),false);
  assert.equal(eligible(new Request('https://api.hubx.pro/v1/firmware/firmwares/update')),false);
  assert.equal(eligible(new Request('https://api.hubx.pro/v1/community/profiles')),false);

  phase='failed new release';failure='chunk';live='b';await load();
  await until(()=>manager.states.get('keyboard').mode==='offline');
  await until(async()=>await window.webContents.executeJavaScript('document.querySelector("button")?.textContent==="Working a"'));
  assert.equal(manager.states.get('keyboard').current.id,first.id,'A failed new release must not replace the good backup');

  phase='live recovery';failure=null;await load();
  assert.equal(manager.states.get('keyboard').mode,'live','Every fresh load must try the live site again');
  assert.equal(await window.webContents.executeJavaScript('document.querySelector("button").textContent'),'Working b');
  manager.markReady('keyboard');await until(()=>manager.states.get('keyboard').current?.id!==first.id);
  const second=manager.states.get('keyboard').current;
  assert.ok(second.entries.some(entry=>entry.url.includes('index-b.js')));
  assert.ok(!second.entries.some(entry=>entry.url.includes('index-a.js')),'A new snapshot must not mix release assets');
  assert.equal(manager.states.get('keyboard').previous.id,first.id);

  phase='maintenance fallback';failure='maintenance';await load();
  await until(()=>manager.states.get('keyboard').mode==='offline');
  assert.equal(manager.states.get('keyboard').current.id,second.id,'A 200 maintenance page must not be promoted');
  phase='metadata fallback';failure='metadata';await load();
  await until(()=>manager.states.get('keyboard').mode==='offline');
  await until(async()=>await window.webContents.executeJavaScript('window.metadata?.data?.label==="b"'));
  assert.equal(manager.states.get('keyboard').current.id,second.id,'A 200 metadata error must not replace the good backup');
  phase='interrupted body';failure='body';await load();assert.equal(manager.states.get('keyboard').mode,'offline');
  phase='interrupted script';failure='asset-body';await load();assert.equal(manager.states.get('keyboard').mode,'offline');
  phase='timeout fallback';failure='timeout';await load();assert.equal(manager.states.get('keyboard').mode,'offline');

  // Corrupt a same-length blob: size checks alone must not accept it. Roll back
  // the complete earlier generation rather than mixing one older file in.
  const broken=second.entries.find(entry=>entry.url.includes('index-b.js'));
  phase='damaged blob rollback';
  fs.writeFileSync(path.join(options.directory,'keyboard',broken.hash),Buffer.alloc(broken.size,32));
  await manager.close();manager=new OfflineBackup(options);manager.attach(deviceSession,'keyboard');
  failure='network';await load();
  assert.equal(manager.states.get('keyboard').generation.id,first.id);
  assert.equal(await window.webContents.executeJavaScript('document.querySelector("button").textContent'),'Working a');

  phase='disable and clear';await manager.setEnabled(false);
  assert.equal(await deviceSession.protocol.isProtocolHandled('https'),false);
  await assert.rejects(manager.handle('keyboard',new Request(root)),'Disabled backup must not serve a saved response');
  await manager.clear();assert.equal(manager.status().devices.some(device=>device.savedAt),false);
  manager.close();clearTimeout(deadline);
  console.log('OFFLINE_TEST=passed: opt-in, HTTPS/WebHID and storage preservation, CSS/modules/metadata replay, lazy assets, restart persistence, live-first recovery, failed-update isolation, 200 maintenance, timeouts, corruption rollback, no private/firmware/POST replay, disable/delete');
  app.exit(0);
}).catch(error=>{console.error(error);manager?.close();app.exit(1)});
