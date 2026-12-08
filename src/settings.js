'use strict';

const elements = {
  enabled: document.querySelector('#enabled'),
  activationMode: document.querySelector('#activation-mode'),
  defaultProfile: document.querySelector('#default-profile'),
  launchAtLogin: document.querySelector('#launch-at-login'),
  minimizeToTray: document.querySelector('#minimize-to-tray'),
  rules: document.querySelector('#rules'),
  ruleTemplate: document.querySelector('#rule-template'),
  processOptions: document.querySelector('#process-options'),
  profileOptions: document.querySelector('#profile-options'),
  addRule: document.querySelector('#add-rule'),
  refresh: document.querySelector('#refresh'),
  save: document.querySelector('#save'),
  status: document.querySelector('#status')
};

function addRule(rule = {}) {
  const fragment = elements.ruleTemplate.content.cloneNode(true);
  const row = fragment.querySelector('.rule');
  row.querySelector('.process-name').value = rule.processName || '';
  row.querySelector('.profile-name').value = rule.profile || '';
  row.querySelector('.remove').addEventListener('click', () => row.remove());
  row.querySelector('.browse').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const executable = await window.automationAPI.browseExecutable();
      if (executable) row.querySelector('.process-name').value = executable;
    } catch (error) {
      renderStatus({ state: 'error', message: error.message || 'Could not open the file picker.' });
    } finally {
      button.disabled = false;
    }
  });
  elements.rules.append(fragment);
}

function setOptions(datalist, values) {
  datalist.replaceChildren(
    ...values.map((value) => {
      const option = document.createElement('option');
      option.value = value;
      return option;
    })
  );
}

function renderState(state) {
  const { config, status } = state;
  elements.enabled.checked = config.enabled;
  elements.activationMode.value = config.activationMode;
  elements.defaultProfile.value = config.defaultProfile;
  elements.launchAtLogin.checked = config.launchAtLogin;
  elements.minimizeToTray.checked = config.minimizeToTray;
  elements.rules.replaceChildren();
  for (const rule of config.rules) addRule(rule);
  if (config.rules.length === 0) addRule();
  renderStatus(status);
}

function renderStatus(status) {
  elements.status.dataset.state = status.state || 'idle';
  elements.status.textContent = status.message || 'Ready.';
}

function collectConfig() {
  return {
    enabled: elements.enabled.checked,
    activationMode: elements.activationMode.value,
    defaultProfile: elements.defaultProfile.value,
    launchAtLogin: elements.launchAtLogin.checked,
    minimizeToTray: elements.minimizeToTray.checked,
    rules: [...elements.rules.querySelectorAll('.rule')].map((row) => ({
      processName: row.querySelector('.process-name').value,
      profile: row.querySelector('.profile-name').value
    }))
  };
}

async function loadSuggestions() {
  const [processes, profiles] = await Promise.all([
    window.automationAPI.getProcesses().catch(() => []),
    window.automationAPI.getProfiles().catch(() => [])
  ]);
  setOptions(elements.processOptions, processes);
  setOptions(elements.profileOptions, profiles);
}

elements.addRule.addEventListener('click', () => addRule());

elements.save.addEventListener('click', async () => {
  elements.save.disabled = true;
  elements.save.textContent = 'Saving…';
  try {
    const state = await window.automationAPI.save(collectConfig());
    renderState(state);
    await loadSuggestions();
  } finally {
    elements.save.disabled = false;
    elements.save.textContent = 'Save settings';
  }
});

elements.refresh.addEventListener('click', async () => {
  elements.refresh.disabled = true;
  elements.refresh.textContent = 'Testing…';
  try {
    renderStatus(await window.automationAPI.refresh());
    await loadSuggestions();
  } finally {
    elements.refresh.disabled = false;
    elements.refresh.textContent = 'Test now';
  }
});

window.automationAPI.onStatus((state) => renderStatus(state.status));

const applyTheme = (theme) => { document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark'; };
window.automationAPI.onTheme(applyTheme);
window.automationAPI.getTheme().then(applyTheme);

Promise.all([window.automationAPI.getState(), loadSuggestions()]).then(([state]) => renderState(state));
