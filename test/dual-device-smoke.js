'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { app, BrowserWindow, Menu, session, dialog } = require('electron');
const { ProfileAutomation } = require('../src/automation');
const { listMouseProfiles } = require('../src/mouse-profiles');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ipi-devices-'));
app.setPath('userData', directory);
process.env.IPI_DUAL_DEVICE_TEST = '1';
const legacy = { enabled: false, activationMode: 'focused', defaultProfile: 'K Normal', rules: [{processName:'game.exe',profile:'K FPS'}], minimizeToTray:true, launchAtLogin:false };
fs.writeFileSync(path.join(directory,'automation.json'),JSON.stringify(legacy));
const savedKeyboard = { deviceType:'hid',vendorId:14126,productId:4188,serialNumber:'' };
const savedMouse = { deviceType:'hid',vendorId:14126,productId:4345,serialNumber:'' };
const unknownDevice = {deviceType:'hid',vendorId:0x1234,productId:999,serialNumber:''};
fs.writeFileSync(path.join(directory,'device-grants.json'),JSON.stringify([savedKeyboard,savedMouse,unknownDevice]));
// Old shared windows could record a mouse under the keyboard role. It should
// not prevent the known mouse from moving to its own host after this upgrade.
fs.writeFileSync(path.join(directory,'device-assignments.json'),JSON.stringify({keyboard:[savedMouse],mouse:[]}));
const permissionChecks = {};
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate) { for(let i=0;i<100;i++){const value=await predicate();if(value)return value;await pause(50)}throw new Error('Test timed out waiting for UI'); }
const deadline=setTimeout(()=>{console.error('DUAL_DEVICE_TEST timeout');app.exit(1)},25000);

function fixture(device) {
  const profiles=device==='mouse'?['M Normal','M FPS','M Edit']:['K Normal','K FPS'];
  return `<!doctype html><html class="dark"><body><div id="app"></div><wujie-app id="host"></wujie-app><script>
    localStorage.setItem('window-device',${JSON.stringify(device)});
    if(${JSON.stringify(device)}==='keyboard')localStorage.setItem('legacy-mouse-profile','Saved mouse profile');
    const guards=[];
    document.querySelector('#app').__vue_app__={config:{globalProperties:{$router:{beforeEach:fn=>guards.push(fn)}}}};
    window.navigateHub=async()=>{for(const guard of guards)if(await guard({path:'/en-us/devices'})===false)return false;window.showHub();return true;};
    const profiles=${JSON.stringify(profiles)};
    let host=document.querySelector('#host');
    window.openedKinds=[];window.wrongDeviceSelections=0;
    const resetHost=()=>{const next=document.createElement('wujie-app');next.id='host';host.replaceWith(next);host=next;};
    const renderDeviceControls=()=>{resetHost();
    ${device==='mouse' ? `
      host.innerHTML='<aside class="left-menu-bar"><ul class="el-menu"></ul></aside><main id="haptic">Haptic settings</main>';
      const menu=host.querySelector('ul');
      profiles.forEach((name,index)=>{const row=document.createElement('li');row.className='el-menu-item'+(index===0?' is-active':'');
        row.innerHTML='<span class="profile-item__name">'+name+'</span>';
        row.addEventListener('click',()=>{for(const old of menu.children)old.classList.remove('is-active');row.classList.add('is-active');
          const mask=document.createElement('div');mask.className='el-loading-mask';mask.style.height='20px';host.append(mask);setTimeout(()=>mask.remove(),600);
        });menu.append(row)});
    ` : `
      const root=host.attachShadow({mode:'open'});root.innerHTML='<button data-slot="profile-trigger">K Normal</button><div id="menu" hidden></div>';
      const trigger=root.querySelector('button'),menu=root.querySelector('#menu');
      if(window.profileOnOpen)trigger.textContent=window.profileOnOpen;
      trigger.addEventListener('click',()=>{menu.hidden=!menu.hidden;if(menu.hidden)return;
        menu.replaceChildren(...profiles.map(name=>{const row=document.createElement('div');row.className='group flex hover:cursor-pointer';
          const span=document.createElement('span');span.textContent=name;row.append(span);
          row.addEventListener('click',()=>{trigger.textContent=name;menu.hidden=true});return row}));
      });
    `}
    };
    window.showHub=()=>{resetHost();
      for(const [kind,offline] of [['keyboard',false],['mouse',false],['mouse',true]]) {
        const card=document.createElement('div');card.className='el-card cursor-pointer'+(offline?' opacity-60':'');card.style.cssText='width:200px;height:100px';
        const image=document.createElement('img');if(kind==='keyboard')image.className='w-auto';card.append(image);
        card.addEventListener('click',()=>{window.openedKinds.push(kind);if(kind===${JSON.stringify(device)})renderDeviceControls();else window.wrongDeviceSelections++});
        host.append(card);
      }
    };window.showHub();
  </script></body></html>`;
}

app.whenReady().then(async()=>{
  for(const device of ['keyboard','mouse']) {
    const deviceSession = session.fromPartition('persist:ipi-'+device);
    const setPermissionHandler = deviceSession.setDevicePermissionHandler.bind(deviceSession);
    deviceSession.setDevicePermissionHandler = handler => { permissionChecks[device] = handler;setPermissionHandler(handler); };
    await deviceSession.protocol.handle('https',()=>new Response(fixture(device),{headers:{'content-type':'text/html'}}));
  }
  require('../src/main');
  const keyboard=await until(()=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='IPI Keyboard'));
  const request = fingerprint => ({origin:'https://qbz.ipigame.cn',deviceType:'hid',device:fingerprint});
  assert.equal(permissionChecks.keyboard(request(savedKeyboard)),true,'Upgrade must retain existing keyboard pairing without an assignment file');
  assert.equal(permissionChecks.keyboard(request(savedMouse)),false,'Keyboard host must not open the mouse connection, even with legacy grants');
  assert.equal(permissionChecks.keyboard(request(unknownDevice)),false,'Unknown legacy models need an explicit role assignment to avoid duplicate ownership');
  assert.equal(permissionChecks.keyboard(request({...savedMouse,productId:999})),false,'Unknown hardware must still require native selection');
  assert.equal(permissionChecks.keyboard({...request(savedKeyboard),origin:'https://example.com'}),false);
  Menu.getApplicationMenu().items[0].submenu.items.find(item=>item.label==='Profile automation settings…').click();
  const settings=await until(()=>BrowserWindow.getAllWindows().find(w=>w.getTitle().includes('Profile Automation')));
  await until(async()=>!settings.webContents.isLoading()&&await settings.webContents.executeJavaScript('Boolean(window.automationAPI)'));
  const api=script=>settings.webContents.executeJavaScript(script);
  const initial=await api('window.automationAPI.getState()');
  assert.deepEqual(initial.config.rules,legacy.rules,'Existing keyboard rules must migrate unchanged');
  const mouseState=await api('window.automationAPI.selectDevice("mouse")');
  assert.equal(mouseState.config.enabled,false);
  assert.deepEqual(mouseState.config.rules,[]);
  assert.equal(mouseState.config.defaultProfile,'');
  await keyboard.webContents.executeJavaScript('localStorage.setItem("legacy-mouse-profile","Saved mouse profile")');
  await api(`window.automationAPI.save({enabled:true,activationMode:'running',defaultProfile:'M Normal',rules:[],launchAtLogin:false,minimizeToTray:true})`);
  const mouse=await until(()=>BrowserWindow.getAllWindows().find(w=>w.getTitle().includes('Hazi II X')));
  assert.equal(permissionChecks.mouse(request(savedMouse)),true,'New mouse window must retain the existing mouse pairing');
  assert.equal(permissionChecks.mouse(request(savedKeyboard)),false,'Mouse host must not open the keyboard connection');
  const originalPicker = dialog.showMessageBox;
  dialog.showMessageBox = async () => ({ response:0 });
  try {
    for (const [device,window,fingerprint] of [['keyboard',keyboard,savedKeyboard],['mouse',mouse,savedMouse]]) {
      await new Promise(resolve=>window.webContents.session.emit('select-hid-device',{preventDefault(){}},
        {deviceList:[{...fingerprint,productName:'Test '+device,deviceId:'test-'+device}]},
        id=>{assert.equal(id,'test-'+device);resolve()}));
    }
  } finally { dialog.showMessageBox = originalPicker; }
  assert.equal(permissionChecks.keyboard(request(savedKeyboard)),true);
  assert.equal(permissionChecks.keyboard(request(savedMouse)),false,'Explicit keyboard assignment must narrow only that window');
  assert.equal(permissionChecks.mouse(request(savedMouse)),true);
  assert.equal(permissionChecks.mouse(request(savedKeyboard)),false,'Explicit mouse assignment must narrow only that window');
  await until(async()=>!mouse.webContents.isLoading()&&await mouse.webContents.executeJavaScript('Boolean(document.querySelector(".left-menu-bar,.el-card"))'));
  assert.notEqual(keyboard.webContents.session,mouse.webContents.session);
  assert.equal(await keyboard.webContents.executeJavaScript('localStorage.getItem("window-device")'),'keyboard');
  assert.equal(await mouse.webContents.executeJavaScript('localStorage.getItem("window-device")'),'mouse');
  assert.equal(await mouse.webContents.executeJavaScript('localStorage.getItem("legacy-mouse-profile")'),'Saved mouse profile');
  // Loading the device list precedes mounting the mouse configurator. Profile
  // suggestions are intentionally read-only and cannot initialize it for us.
  await until(async()=>await mouse.webContents.executeJavaScript('Boolean(document.querySelector(".left-menu-bar .el-menu-item"))'));
  assert.deepEqual(await api('window.automationAPI.getProfiles()'),['M Normal','M FPS','M Edit']);
  assert.equal(await mouse.webContents.executeJavaScript('window.wrongDeviceSelections'),0);
  assert.equal(await keyboard.webContents.executeJavaScript('window.wrongDeviceSelections'),0);
  await api(`window.automationAPI.save({enabled:false,activationMode:'focused',defaultProfile:'M Normal',rules:[],launchAtLogin:false,minimizeToTray:true})`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory,'automation.json'),'utf8')).rules,legacy.rules);

  // The keyboard and mouse initialize independently. Reading mouse suggestions
  // above is not a readiness barrier for the keyboard on a clean, faster runner.
  await until(async()=>await keyboard.webContents.executeJavaScript('Boolean(document.querySelector("#host").shadowRoot?.querySelector("[data-slot=profile-trigger]"))'));

  let focus=null;
  const cases=path.join(directory,'cases');
  const engines=['keyboard','mouse'].map(device=>new ProfileAutomation({userDataPath:cases,device,getWebContents:()=>device==='mouse'?mouse.webContents:keyboard.webContents,getForegroundProcess:()=>focus}));
  engines[0].saveConfig({...legacy,enabled:true});engines[0].stop();
  engines[1].saveConfig({enabled:true,defaultProfile:'M Normal',activationMode:'focused',rules:[{processName:'game.exe',profile:'M FPS'},{processName:'editor.exe',profile:'M Edit'}]});engines[1].stop();
  focus='game.exe';await Promise.all(engines.map(engine=>engine.tick()));
  assert.equal(engines[0].appliedProfile,'K FPS',JSON.stringify(engines[0].lastStatus));assert.equal(engines[1].appliedProfile,'M FPS',JSON.stringify(engines[1].lastStatus));
  const keyboardPage=keyboard.webContents.mainFrame.processId;
  await mouse.webContents.executeJavaScript('location.hash="/driver/vibration";document.querySelector("#haptic").textContent="Custom vibration settings"');
  focus='editor.exe';await Promise.all(engines.map(engine=>engine.tick()));
  assert.equal(engines[0].appliedProfile,'K Normal','Keyboard must restore while mouse haptics page is open');
  assert.equal(engines[1].appliedProfile,'M Edit',JSON.stringify(engines[1].lastStatus));
  assert.equal(keyboard.webContents.mainFrame.processId,keyboardPage);
  assert.equal(await keyboard.webContents.executeJavaScript('document.querySelector("#host").shadowRoot.querySelector("button").textContent'),'K Normal');
  focus='firefox.exe';await Promise.all(engines.map(engine=>engine.tick()));
  assert.equal(engines[0].appliedProfile,'K Normal');assert.equal(engines[1].appliedProfile,'M Normal');
  await until(async()=>await keyboard.webContents.executeJavaScript('Boolean(window.__ipiRetainedDevice?.ready)'));
  const keyboardEntries=await keyboard.webContents.executeJavaScript('window.openedKinds.length');
  assert.equal(await keyboard.webContents.executeJavaScript('window.navigateHub()'),false,'My devices should show the chooser without unloading keyboard controls');
  await engines[0].tick();
  assert.equal(await keyboard.webContents.executeJavaScript('document.querySelector("#host").shadowRoot.querySelector("button").textContent'),'K Normal','Keyboard connection must survive returning to the chooser');
  assert.equal(await keyboard.webContents.executeJavaScript('window.openedKinds.length'),keyboardEntries,'Returning to the chooser must not reopen a hardware connection');
  const chooser=await until(()=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='IPI — My devices'));
  await until(()=>!chooser.webContents.isLoading());
  await until(async()=>await chooser.webContents.executeJavaScript('document.querySelector("main").getAttribute("aria-busy")==="false"'));
  const liveWindows=BrowserWindow.getAllWindows().length;
  const originalExecute=[keyboard,mouse].map(window=>window.webContents.executeJavaScript.bind(window.webContents));
  let backgroundScans=0;
  for(const [index,window] of [keyboard,mouse].entries())window.webContents.executeJavaScript=(...args)=>{backgroundScans++;return originalExecute[index](...args)};
  try { for(let pass=0;pass<20;pass++)await Promise.all(engines.map(engine=>engine.tick())); }
  finally { for(const [index,window] of [keyboard,mouse].entries())window.webContents.executeJavaScript=originalExecute[index]; }
  assert.equal(backgroundScans,0,'Unchanged profiles must not scan the renderer or send more device commands');
  assert.equal(BrowserWindow.getAllWindows().length,liveWindows,'Polling must not create extra browser contexts');
  await chooser.webContents.executeJavaScript('document.querySelector("[data-action=mouse]").click()');
  await pause(100);
  await until(async()=>await mouse.webContents.executeJavaScript('Boolean(window.__ipiRetainedDevice?.ready)'));
  assert.equal(await mouse.webContents.executeJavaScript('window.navigateHub()'),false,'Mouse must remain mounted behind the chooser too');
  const mouseControl=engines[1].getWebContents;engines[1].getWebContents=()=>null;engines[1].appliedProfile='';
  focus='game.exe';await Promise.all(engines.map(engine=>engine.tick()));
  assert.equal(engines[0].appliedProfile,'K FPS','Mouse disconnect must not block keyboard');
  assert.equal(engines[1].lastStatus.state,'waiting');engines[1].getWebContents=mouseControl;
  assert.deepEqual(await listMouseProfiles(mouse.webContents),['M Normal','M FPS','M Edit']);
  await mouse.webContents.executeJavaScript(`(()=>{
    const row=[...document.querySelectorAll('.el-menu-item')].find(row=>row.textContent==='M FPS');
    window.confirmationClicks=0;
    row.addEventListener('click',event=>{event.stopImmediatePropagation();window.confirmationClicks++;
      const box=document.createElement('div');box.className='el-message-box';box.style.height='40px';box.textContent='Save onboard profile?';document.body.append(box);
    },{capture:true,once:true});
  })()`);
  await engines[1].tick();assert.equal(engines[1].lastStatus.state,'waiting');
  await engines[1].tick();assert.equal(await mouse.webContents.executeJavaScript('window.confirmationClicks'),1,'Must not repeatedly open or answer an IPI prompt');
  await mouse.webContents.executeJavaScript('document.querySelector(".el-message-box").remove()');
  await engines[1].tick();assert.equal(engines[1].appliedProfile,'M FPS');
  clearTimeout(deadline);
  console.log('DUAL_DEVICE_TEST=passed: legacy rules, exclusive device permissions, real main IPC, independent profiles, retained navigation, idle scan suppression, independent defaults, disconnect isolation');
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1)});
