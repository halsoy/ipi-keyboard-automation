'use strict';

const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { listProfiles, switchProfileByName } = require('../src/automation');

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false });
  const html = `<!doctype html>
    <html>
      <body>
        <div id="host"></div>
        <script>
          const root = document.querySelector('#host').attachShadow({ mode: 'open' });
          root.innerHTML = '<button data-slot="profile-trigger">Normal</button><div id="menu" hidden></div>';
          const trigger = root.querySelector('[data-slot="profile-trigger"]');
          const menu = root.querySelector('#menu');
          const profiles = ['Normal', 'FPS', 'Work'];
          trigger.addEventListener('click', () => {
            menu.hidden = !menu.hidden;
            if (menu.hidden) return;
            menu.replaceChildren(...profiles.map((profile) => {
              const row = document.createElement('div');
              row.className = 'group flex hover:cursor-pointer';
              const label = document.createElement('div');
              label.textContent = profile;
              row.append(label);
              row.addEventListener('click', () => {
                trigger.textContent = profile;
                menu.hidden = true;
              });
              return row;
            }));
          });
        </script>
      </body>
    </html>`;

  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const profiles = await listProfiles(window.webContents);
  assert.deepEqual(profiles, ['Normal', 'FPS', 'Work']);

  const result = await switchProfileByName(window.webContents, 'FPS');
  assert.equal(result.ok, true);
  assert.equal(result.profile, 'FPS');

  console.log(`PROFILE_SWITCH_SMOKE_TEST_RESULT=${JSON.stringify({ profiles, result })}`);
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
