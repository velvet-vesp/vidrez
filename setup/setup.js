'use strict';
const $ = (id) => document.getElementById(id);

const copy = async (text, btn) => {
  await navigator.clipboard.writeText(text);
  const old = btn.textContent;
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = old; }, 1200);
};

document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copy, b)));

fetch(browser.runtime.getURL('setup/userChrome.css')).then((r) => r.text()).then((css) => {
  $('css').textContent = css;
  $('copyCss').addEventListener('click', (e) => copy(css, e.target));
  $('downloadCss').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
    a.download = 'userChrome.css';
    a.click();
  });
});

$('test').addEventListener('click', async () => {
  const tab = await browser.tabs.getCurrent();
  $('status').textContent = 'Toolbars should be hidden now…';
  await browser.windows.update(tab.windowId, { titlePreface: '⁣' });
  setTimeout(async () => {
    await browser.windows.update(tab.windowId, { titlePreface: '' });
    $('status').textContent = 'Did they disappear? If not, check the steps and restart Firefox.';
  }, 3000);
});
