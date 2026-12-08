'use strict';
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.whenReady().then(async () => {
  const directory = path.join(__dirname, '../src/assets');
  const svg = fs.readFileSync(path.join(directory, 'icon.svg'), 'utf8');
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await window.loadURL('data:text/html,<html></html>');
  const data = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
    const image=new Image(); image.onload=()=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
      canvas.getContext('2d').drawImage(image,0,0,256,256);resolve(canvas.toDataURL('image/png'));
    };image.onerror=reject;image.src=${JSON.stringify('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'))};
  })`);
  const icon = nativeImage.createFromDataURL(data);
  fs.writeFileSync(path.join(directory, 'icon.png'), icon.toPNG());
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = sizes.map(size => icon.resize({ width: size, height: size }).toPNG());
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const entry = 6 + i * 16;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[i].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += images[i].length;
  });
  fs.writeFileSync(path.join(directory, 'icon.ico'), Buffer.concat([header, ...images]));
  console.log('Generated Windows icon (16–256 px) and PNG.');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
