// VidRez — background script: keyboard shortcuts and "fill window" routing.
/* global WF_DEFAULTS, WF_MODES, WF_MODE_LABELS */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ask every frame of the tab which one holds the main video, then toggle the
// window fill in that frame (or end it in the frame that is filling).
async function toggleFill(tabId) {
  const nonce = Math.random().toString(36).slice(2);
  const results = [];
  const listener = (msg, sender) => {
    if (msg && msg.cmd === 'probe-result' && msg.nonce === nonce && sender.tab && sender.tab.id === tabId) {
      results.push({ ...msg, frameId: sender.frameId });
    }
  };
  browser.runtime.onMessage.addListener(listener);
  try {
    await browser.tabs.sendMessage(tabId, { cmd: 'probe', nonce }).catch(() => {});
    await sleep(150);
  } finally {
    browser.runtime.onMessage.removeListener(listener);
  }
  const filling = results.find((r) => r.filling);
  if (filling) {
    await browser.tabs.sendMessage(tabId, { cmd: 'exit-fill' }, { frameId: filling.frameId }).catch(() => {});
    return { ok: true, action: 'exit' };
  }
  const best = results.filter((r) => r.score > 0).sort((a, b) => b.score - a.score)[0];
  if (!best) return { ok: false, reason: 'no-video' };
  await browser.tabs.sendMessage(tabId, { cmd: 'toggle-fill' }, { frameId: best.frameId }).catch(() => {});
  return { ok: true, action: 'enter' };
}

async function cycleMode(tabId) {
  const s = { ...WF_DEFAULTS, ...(await browser.storage.local.get(null)) };
  const next = WF_MODES[(WF_MODES.indexOf(s.mode) + 1) % WF_MODES.length];
  await browser.storage.local.set({ mode: next });
  if (tabId != null) {
    browser.tabs.sendMessage(tabId, { cmd: 'osd', text: `Fit: ${WF_MODE_LABELS[next]}` }).catch(() => {});
  }
}

browser.commands.onCommand.addListener(async (command, tab) => {
  const tabId = tab ? tab.id : (await browser.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  if (tabId == null) return;
  if (command === 'toggle-fill') toggleFill(tabId);
  else if (command === 'cycle-mode') cycleMode(tabId);
});

// ---- Hiding Firefox's tabs and toolbars while a video fills the window.
// 'hide': an invisible marker is put in front of the window title; the
//         user's userChrome.css hides the toolbars while it is there, and the
//         window keeps its size and position.
// 'fullscreen': the whole Firefox window goes fullscreen (like F11).
// Records live in storage.session because this background page can unload.
const UI_KEY = 'browserUi'; // { [windowId]: { tabId, how, prevState } }
const MARK = '⁣'; // INVISIBLE SEPARATOR, matched by userChrome.css

async function getUiState() {
  return (await browser.storage.session.get(UI_KEY))[UI_KEY] || {};
}

// Last result per window, shown in the panel so problems are visible.
const STATUS_KEY = 'browserUiStatus'; // { [windowId]: { at, text, error } }
async function noteStatus(windowId, text, error = false) {
  const all = (await browser.storage.session.get(STATUS_KEY))[STATUS_KEY] || {};
  all[String(windowId)] = { at: Date.now(), text, error };
  await browser.storage.session.set({ [STATUS_KEY]: all });
  if (error) console.warn('VidRez:', text);
}

// Always (re)applies, so leftover state from an earlier video, a manual F11
// or a reloaded add-on can never block it.
async function applyBrowserUi(tab, how) {
  if (!tab || tab.windowId == null) return;
  const all = await getUiState();
  const key = String(tab.windowId);
  const rec = all[key];
  if (rec && (rec.tabId !== tab.id || rec.how !== how)) await restoreWindow(tab.windowId, all);
  if (how === 'hide') {
    all[key] = { tabId: tab.id, how };
    await browser.storage.session.set({ [UI_KEY]: all });
    await browser.windows.update(tab.windowId, { titlePreface: MARK });
    await noteStatus(tab.windowId, 'Tabs and toolbars hidden');
  } else if (how === 'fullscreen') {
    const win = await browser.windows.get(tab.windowId);
    const mine = all[key] && all[key].how === 'fullscreen';
    if (win.state === 'fullscreen' && !mine) {
      await noteStatus(tab.windowId, 'Firefox was already fullscreen');
      return; // the user's own F11: leave it alone
    }
    if (!mine) {
      all[key] = { tabId: tab.id, how, prevState: win.state };
      await browser.storage.session.set({ [UI_KEY]: all });
    }
    if (win.state !== 'fullscreen') await browser.windows.update(tab.windowId, { state: 'fullscreen' });
    await noteStatus(tab.windowId, 'Firefox made fullscreen');
  }
}

async function restoreWindow(windowId, all) {
  const key = String(windowId);
  const rec = all[key];
  if (!rec) return;
  delete all[key];
  await browser.storage.session.set({ [UI_KEY]: all });
  try {
    if (rec.how === 'hide') {
      await browser.windows.update(windowId, { titlePreface: '' });
    } else {
      const state = ['maximized', 'normal', 'minimized'].includes(rec.prevState) ? rec.prevState : 'normal';
      await browser.windows.update(windowId, { state });
    }
    await noteStatus(windowId, 'Tabs and toolbars shown again');
  } catch (e) {
    await noteStatus(windowId, `Could not restore the window: ${e.message || e}`, true).catch(() => {});
  }
}

// Reloading or leaving the page, switching tabs or closing the tab ends it too.
async function restoreFor(match) {
  const all = await getUiState();
  for (const [key, rec] of Object.entries(all)) {
    if (match(Number(key), rec)) await restoreWindow(Number(key), all);
  }
}
browser.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') restoreFor((w, rec) => rec.tabId === tabId).catch(() => {});
}, { properties: ['status'] });
browser.tabs.onActivated.addListener(({ tabId, windowId }) => {
  restoreFor((w, rec) => w === windowId && rec.tabId !== tabId).catch(() => {});
});
browser.tabs.onRemoved.addListener((tabId) => {
  restoreFor((w, rec) => rec.tabId === tabId).catch(() => {});
});

browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.cmd === 'popup-toggle-fill') return toggleFill(msg.tabId);
  if (msg && msg.cmd === 'browser-ui-check' && sender.tab) {
    return msg.ok
      ? noteStatus(sender.tab.windowId, 'Tabs and toolbars hidden')
      : noteStatus(sender.tab.windowId,
        "Firefox didn't hide its toolbars: userChrome.css isn't active. See the one-time setup.", true);
  }
  if (msg && msg.cmd === 'browser-ui') {
    const tab = sender.tab;
    if (!tab) return undefined;
    const work = msg.how === 'show'
      ? restoreFor((w, rec) => w === tab.windowId && rec.tabId === tab.id)
      : applyBrowserUi(tab, msg.how);
    return work.catch((e) => noteStatus(tab.windowId, `Could not change the toolbars: ${e.message || e}`, true));
  }
  return undefined;
});
