'use strict';
const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  let busy=false;
  const status=document.querySelector('#status');
  const picker=document.querySelector('#add-dialog');
  const request = value => ipcRenderer.invoke('automation:hub-request',value);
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
    document.querySelector('main').setAttribute('aria-busy','false');
  };
  const refresh = async () => {
    try { render(await request({action:'devices'})); }
    catch { status.textContent='Could not read the device list. Try Refresh devices.'; }
  };
  const perform = async operation => {
    if(busy)return;busy=true;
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
    }
  };
  for (const button of document.querySelectorAll('button[data-action]')) {
    button.addEventListener('click', () => ipcRenderer.send('automation:hub-action', button.dataset.action));
  }
  document.querySelector('#add-device').addEventListener('click',()=>picker.showModal());
  document.querySelector('#cancel-add').addEventListener('click',()=>picker.close());
  for(const button of document.querySelectorAll('button[data-pair]'))button.addEventListener('click',()=>void perform({action:'pair',kind:button.dataset.pair}));
  document.querySelector('#refresh-devices').addEventListener('click',()=>void refresh());
  ipcRenderer.on('automation:hub-devices',(_event,groups)=>render(groups));
  void refresh();
});
