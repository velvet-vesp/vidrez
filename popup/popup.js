/* global WF_DEFAULTS */
'use strict';

const $ = (id) => document.getElementById(id);
let S = { ...WF_DEFAULTS };
let tab = null;
let host = '';

const save = (patch) => {
  Object.assign(S, patch);
  render();
  browser.storage.local.set(patch);
};

// Sliders save at most every 40 ms while dragging, so the video follows live.
const throttled = {};
const saveSoon = (key, value) => {
  S[key] = value;
  render();
  if (throttled[key]) return;
  throttled[key] = setTimeout(() => {
    throttled[key] = null;
    browser.storage.local.set({ [key]: S[key] });
  }, 40);
};

const fmtScale = (n) => `${Number(n).toFixed(2)}×`;
const fmtPan = (n) => `${Math.round(n * 100)}`;

function render() {
  $('enabled').checked = S.enabled;
  $('main').classList.toggle('off', !S.enabled);

  document.querySelectorAll('.mode').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === S.mode)));
  $('customPanel').classList.toggle('show', S.mode === 'custom');
  $('panPanel').classList.toggle('show', S.mode === 'upscale' || S.mode === 'custom');

  for (const [key, fmt] of [['customX', fmtScale], ['customY', fmtScale], ['panX', fmtPan], ['panY', fmtPan]]) {
    $(key).value = S[key];
    $(`${key}Out`).textContent = fmt(S[key]);
  }

  $('intercept').checked = S.intercept;
  document.querySelectorAll('#browserUi button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === S.browserUi)));
  const hint = $('browserUiHint');
  hint.textContent = '';
  if (S.browserUi === 'hide') {
    hint.append('The window keeps its size. Needs a ');
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = 'one-time setup';
    a.addEventListener('click', (e) => {
      e.preventDefault();
      browser.tabs.create({ url: browser.runtime.getURL('setup/setup.html') });
      window.close();
    });
    hint.append(a, '.');
  } else if (S.browserUi === 'fullscreen') {
    hint.textContent = 'Firefox fills the whole monitor, like F11.';
  }
  document.querySelectorAll('#area button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === S.area)));
  document.querySelectorAll('#align button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === S.align)));
  $('areaPanel').classList.toggle('show', S.area === 'custom');
  $('alignField').classList.toggle('hidden', S.area === 'full');
  for (const key of ['areaW', 'areaH']) {
    $(key).value = S[key];
    $(`${key}Out`).textContent = `${S[key]}%`;
  }

  $('siteOff').checked = !!host && S.disabledSites.includes(host);
}

function bind() {
  $('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
  $('intercept').addEventListener('change', (e) => save({ intercept: e.target.checked }));
  document.querySelectorAll('#browserUi button').forEach((b) => b.addEventListener('click', () => save({ browserUi: b.dataset.v })));

  document.querySelectorAll('.mode').forEach((b) => b.addEventListener('click', () => save({ mode: b.dataset.mode })));

  for (const key of ['customX', 'customY', 'panX', 'panY', 'areaW', 'areaH']) {
    $(key).addEventListener('input', (e) => saveSoon(key, Number(e.target.value)));
    $(key).addEventListener('dblclick', () => save({ [key]: WF_DEFAULTS[key] }));
  }

  document.querySelectorAll('.presets .chip').forEach((b) => b.addEventListener('click', () => {
    const [x, y] = b.dataset.xy.split(',').map(Number);
    save({ customX: x, customY: y });
  }));

  document.querySelectorAll('#area button').forEach((b) => b.addEventListener('click', () => save({ area: b.dataset.v })));
  document.querySelectorAll('#align button').forEach((b) => b.addEventListener('click', () => save({ align: b.dataset.v })));

  $('siteOff').addEventListener('change', (e) => {
    const list = S.disabledSites.filter((h) => h !== host);
    if (e.target.checked) list.push(host);
    save({ disabledSites: list });
  });

  $('fillNow').addEventListener('click', async () => {
    if (!tab) return;
    const res = await browser.runtime.sendMessage({ cmd: 'popup-toggle-fill', tabId: tab.id }).catch(() => null);
    if (res && res.ok) window.close();
    else $('status').textContent = 'No video found on this page.';
  });
}

async function init() {
  S = { ...WF_DEFAULTS, ...(await browser.storage.local.get(null)) };
  [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  try {
    const url = new URL(tab.url);
    if (url.protocol === 'http:' || url.protocol === 'https:') host = url.hostname;
  } catch (_) { /* no URL */ }
  if (host) $('siteName').textContent = host;
  else $('siteRow').hidden = true;

  const cmds = await browser.commands.getAll().catch(() => []);
  const key = (name) => (cmds.find((c) => c.name === name) || {}).shortcut;
  const parts = [];
  if (key('toggle-fill')) parts.push(`${key('toggle-fill')} fill window`);
  if (key('cycle-mode')) parts.push(`${key('cycle-mode')} next fit`);
  $('keys').textContent = parts.length ? `Shortcuts: ${parts.join(' · ')}` : '';

  render();
  bind();
  showUiStatus();
}

// Last thing VidRez did with Firefox's toolbars in this window.
async function showUiStatus() {
  if (!tab || !browser.storage.session) return;
  const all = (await browser.storage.session.get('browserUiStatus')).browserUiStatus || {};
  const st = all[String(tab.windowId)];
  if (!st) return;
  const time = new Date(st.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const el = $('browserUiStatus');
  el.textContent = `Last: ${st.text} (${time})`;
  el.classList.toggle('error', !!st.error);
}

init();
