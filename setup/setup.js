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

// When Firefox hides its toolbars, this page gets taller: measure that.
$('test').addEventListener('click', async () => {
  const tab = await browser.tabs.getCurrent();
  const status = $('status');
  status.className = 'status';
  status.textContent = 'Testing…';
  const before = window.innerHeight;
  await browser.windows.update(tab.windowId, { titlePreface: '\u2063' });
  await new Promise((r) => setTimeout(r, 1500));
  const grew = window.innerHeight - before;
  await new Promise((r) => setTimeout(r, 1500));
  await browser.windows.update(tab.windowId, { titlePreface: '' });
  if (grew > 10) {
    status.textContent = `It works: Firefox hid its toolbars (the page got ${grew} px taller).`;
  } else {
    status.className = 'status bad';
    status.textContent = 'Firefox did not hide its toolbars, so it is not loading userChrome.css yet. ' +
      'See "If the test fails" below.';
  }
});
