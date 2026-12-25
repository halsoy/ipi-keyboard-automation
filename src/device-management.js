'use strict';

const trusted = contents => {
  try { return contents && !contents.isDestroyed() && new URL(contents.getURL()).origin === 'https://qbz.ipigame.cn'; }
  catch { return false; }
};

// Read the live IPI store. Do not enumerate, open or poll hardware to populate
// the chooser; receiver presence alone does not mean a wireless mouse is online.
async function deviceSnapshot(contents, kind) {
  if (!trusted(contents)) return { kind, status: 'loading', devices: [] };
  try {
    return await contents.executeJavaScript(`(() => {
      const kind=${JSON.stringify(kind)};
      const stores=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s;
      const store=stores && [...stores.values()].find(value=>Array.isArray(value.devices) && typeof value.switchDevice==='function');
      if(!store)return {kind,status:'loading',devices:[]};
      const devices=store.devices.filter(device=>device.type===kind).map(device=>{
        const basics=device.basics||{};
        const battery=[basics.batteryPercentage,basics.battery,basics.level].find(value=>typeof value==='number' && Number.isFinite(value) && value>=0 && value<=100);
        return {id:String(device.ID),name:String(device.name||('IPI '+kind)),
          connected:Boolean(device.online && device.opened && device.device?.opened),
          active:String(store.activeDeviceId)===String(device.ID),
          connection:String(device.connection||''),battery:battery===undefined?null:Math.round(battery)};
      });
      return {kind,status:'ready',devices};
    })()`);
  } catch { return { kind, status: 'unavailable', devices: [] }; }
}

async function requestDevice(contents) {
  if (!trusted(contents)) return { ok:false, reason:'IPI is still loading. Open the device settings and try again.' };
  try {
    return await contents.executeJavaScript(`(async () => {
      // Reuse the exact singleton used by IPI's Add new device button. Resolve
      // its current module URL, rather than pinning a vendor asset hash/export.
      const urls=[...performance.getEntriesByType('resource').map(entry=>entry.name),
        ...[...document.querySelectorAll('link[rel="modulepreload"]')].map(link=>link.href)];
      const url=urls.find(value=>{try {const parsed=new URL(value);return parsed.origin===location.origin && /\\/useDevicesStore-[^/]+\\.js$/.test(parsed.pathname)}catch{return false}});
      if(!url)return {ok:false,reason:'IPI’s device connection controls are not ready. Open the device settings and try Add device again.'};
      const module=await import(url);
      const controller=Object.values(module).find(value=>value && typeof value.requestDevice==='function' && value.devices);
      if(!controller)return {ok:false,reason:'IPI’s device connection interface has changed. Its existing connection is left running.'};
      try { await controller.requestDevice();return {ok:true}; }
      catch(error) {
        if(error?.name==='NotFoundError' || error?.message==='ERR_NO_DEVICE')return {ok:false,canceled:true};
        return {ok:false,reason:String(error?.message||'IPI could not connect the device.')};
      }
    })()`, true);
  } catch(error) { return {ok:false,reason:error.message||'IPI could not open the device picker.'}; }
}

async function selectDevice(contents, id, kind) {
  if (!trusted(contents)) return {ok:false,reason:'IPI is still loading.'};
  try {
    return await contents.executeJavaScript(`(async()=>{
      const app=document.querySelector('#app')?.__vue_app__?.config.globalProperties;
      const store=app?.$pinia?._s && [...app.$pinia._s.values()].find(value=>Array.isArray(value.devices)&&typeof value.switchDevice==='function');
      const device=store?.devices.find(device=>device.type===${JSON.stringify(kind)} && String(device.ID)===${JSON.stringify(String(id))});
      if(!device?.online || !device.opened || !device.device?.opened)return {ok:false,reason:'That device is offline. Wake or reconnect it first.'};
      if(String(store.activeDeviceId)!==String(device.ID))store.switchDevice(device.ID);
      await app.$router.push({name:'Container'});
      return {ok:true};
    })()`);
  } catch(error) { return {ok:false,reason:error.message||'IPI could not open that device.'}; }
}

// Keep app-triggered profile writes from overlapping a pairing/device-change
// operation. A canceled picker leaves the applied-profile cache untouched.
async function manageDevice(engine, action) {
  if(engine?.managementBusy)return {ok:false,reason:'A device operation is already in progress.'};
  if(engine)engine.managementBusy=true;
  try {
    const deadline=Date.now()+15000;
    while(engine?.tickRunning) {
      if(Date.now()>deadline)return {ok:false,reason:'A profile change is still finishing. Please try again.'};
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    const result=await action();
    if(result.ok && engine)engine.appliedProfile='';
    return result;
  } finally {
    if(engine)engine.managementBusy=false;
  }
}

module.exports = { deviceSnapshot, requestDevice, selectDevice, manageDevice };
