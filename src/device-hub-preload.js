'use strict';
const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  let busy=false;
  let offlineBusy=false,offlineState=null;
  let preparation=null;
  const status=document.querySelector('#status');
  const picker=document.querySelector('#add-dialog');
  const request = value => ipcRenderer.invoke('automation:hub-request',value);
  const renderOffline = state => {
    if(!state)return;offlineState=state;
    const saved=state.devices.filter(device=>device.savedAt);
    const usingSaved=state.devices.some(device=>device.mode==='offline');
    document.querySelector('#offline-enabled').checked=state.enabled;
    document.querySelector('#offline-enabled').disabled=offlineBusy||busy;
    document.querySelector('#backup-refresh').disabled=!state.enabled||offlineBusy||busy;
    document.querySelector('#backup-clear').disabled=!saved.length||offlineBusy||busy;
    document.querySelector('#backup-summary').textContent=!state.enabled?'Off. Live IPI pages only.':state.devices.some(device=>device.error)?'Backup could not be refreshed. Any previous backup is kept.':`${saved.length} of 2 device backups ready.`;
    const list=document.querySelector('#backup-list');list.replaceChildren();
    for(const device of state.devices) {
      const line=document.createElement('p');
      line.textContent=(device.kind==='mouse'?'Mouse: ':'Keyboard: ')+(device.savedAt?'Saved '+new Date(device.savedAt).toLocaleString():device.preparing?'Waiting for a complete online load.':'No saved version yet.');
      if(device.error)line.textContent+=' '+device.error;list.append(line);
      if(device.mode==='offline')line.textContent+=' Using saved version.';
    }
    const source=document.querySelector('#source-status');source.textContent=usingSaved?'SAVED IPI':'LIVE IPI';source.classList.toggle('saved',usingSaved);
    source.title=usingSaved?'A saved configurator is running. Update backup or reload settings to try live IPI again.':'The configurators use IPI’s live website.';
    document.querySelector('#about-backup-status').textContent=state.enabled?`Backup enabled · ${saved.length} of 2 device backups prepared.`:'Offline backup is currently off.';
    if(preparation && state.enabled) {
      const updated=state.devices.filter(device=>device.savedAt && device.savedAt!==preparation[device.kind]);
      if(state.devices.some(device=>device.error)) {status.textContent=usingSaved?'Live IPI is unavailable. Using the saved configurator.':'The backup could not be refreshed. Any previous saved version is kept.';preparation=null;}
      else if(updated.length) {status.textContent=updated.map(device=>device.kind==='mouse'?'Mouse':'Keyboard').join(' and ')+' backup saved. See Backup details for each device.';preparation=null;}
    }
  };
  const changeOffline = async value => {
    if(offlineBusy||busy)return;offlineBusy=true;if(offlineState)renderOffline(offlineState);
    preparation=value===true || value==='refresh'?Object.fromEntries((offlineState?.devices||[]).map(device=>[device.kind,device.savedAt])):null;
    status.textContent=value===true || value==='refresh'?'Preparing an offline backup. Device pages are reloading…':'';
    try {renderOffline(await request({action:'offline',value}));}
    catch(error) {status.textContent=error.message||'Could not change the backup setting.';}
    finally {offlineBusy=false;if(offlineState)renderOffline(offlineState);}
  };
  const render = groups => {
    if(!Array.isArray(groups))return;
    for(const group of groups) {
      if(!['keyboard','mouse'].includes(group.kind))continue;
      const section=document.querySelector(`[data-kind="${group.kind}"]`);
      const list=section.querySelector('.devices');
      list.replaceChildren();
      section.querySelector('.summary').textContent=group.status==='ready'
        ? `${group.devices.filter(device=>device.connected).length} connected` : 'Waiting for IPI…';
      for(const device of group.devices) {
        const row=document.createElement('li');row.dataset.connected=String(device.connected);
        const name=document.createElement('strong');name.textContent=device.name;
        const description=document.createElement('small');
        const connection=device.connection==='wired'?'USB':device.connection==='wireless'?'2.4 GHz':device.connection;
        const details=[device.connected?'Connected':'Offline / sleeping',connection];
        if(device.connected && device.battery!==null)details.push(`${device.battery}% battery`);
        if(device.active && device.connected)details.push('Current device');
        description.textContent=details.filter(Boolean).join(' · ');
        const text=document.createElement('div');text.append(name,description);
        const open=document.createElement('button');open.textContent='Open settings';open.disabled=!device.connected;
        open.addEventListener('click',()=>void perform({action:'select',kind:group.kind,id:device.id}));
        row.append(text,open);list.append(row);
      }
      if(!group.devices.length) {
        const empty=document.createElement('li');empty.className='empty';
        empty.textContent=group.status==='ready'?'No devices listed. Add a device to connect it.':'Loading the device list from IPI…';list.append(empty);
      }
    }
    const connected=groups.reduce((sum,group)=>sum+group.devices.filter(device=>device.connected).length,0);
    document.querySelector('#connected-count').textContent=`${connected} device${connected===1?'':'s'} connected`;
    document.querySelector('main').setAttribute('aria-busy','false');
  };
  const refresh = async () => {
    try { render(await request({action:'devices'})); }
    catch { status.textContent='Could not read the device list. Try Refresh devices.'; }
  };
  const perform = async operation => {
    if(busy||offlineBusy)return;busy=true;if(offlineState)renderOffline(offlineState);
    picker.close();
    status.textContent=operation.action==='pair'?'Choose your device in the connection dialog…':'Opening device settings…';
    for(const button of document.querySelectorAll('button[data-pair],#add-device'))button.disabled=true;
    try {
      const result=await request(operation);
      status.textContent=result?.ok ? (operation.action==='pair'?'Device authorized. IPI is finishing the connection.':'')
        : result?.canceled ? 'No device was added.' : result?.reason || 'The device operation could not be completed.';
      await refresh();
    } catch(error) { status.textContent=error.message||'Could not connect the device.'; }
    finally {
      busy=false;for(const button of document.querySelectorAll('button[data-pair],#add-device'))button.disabled=false;
      if(offlineState)renderOffline(offlineState);
    }
  };
  for (const button of document.querySelectorAll('button[data-action]')) {
    button.addEventListener('click', () => ipcRenderer.send('automation:hub-action', button.dataset.action));
  }
  document.querySelector('#add-device').addEventListener('click',()=>picker.showModal());
  document.querySelector('#cancel-add').addEventListener('click',()=>picker.close());
  for(const button of document.querySelectorAll('button[data-pair]'))button.addEventListener('click',()=>void perform({action:'pair',kind:button.dataset.pair}));
  document.querySelector('#refresh-devices').addEventListener('click',()=>void refresh());
  document.querySelector('#about').addEventListener('click',()=>document.querySelector('#about-dialog').showModal());
  document.querySelector('#about-close').addEventListener('click',()=>document.querySelector('#about-dialog').close());
  document.querySelector('#offline-enabled').addEventListener('change',event=>void changeOffline(event.target.checked));
  document.querySelector('#backup-refresh').addEventListener('click',()=>void changeOffline('refresh'));
  document.querySelector('#backup-clear').addEventListener('click',()=>void changeOffline('clear'));
  ipcRenderer.on('automation:hub-offline',(_event,state)=>renderOffline(state));
  ipcRenderer.on('automation:hub-devices',(_event,groups)=>render(groups));
  void request({action:'app-info'}).then(info=>{if(info){document.querySelector('#app-version').textContent='Version '+info.version;renderOffline(info.offline)}}).catch(()=>{});
  void refresh();
});
