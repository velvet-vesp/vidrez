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

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.cmd === 'popup-toggle-fill') return toggleFill(msg.tabId);
  return undefined;
});
