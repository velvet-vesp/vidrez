// VidRez — runs in the page's own JavaScript world (MAIN) at document_start.
//
// It replaces the Fullscreen API so that when a site's player asks for
// fullscreen, the player fills the browser window (or a custom area) instead
// of the whole screen. The site is told it is in fullscreen, so its player
// switches to its fullscreen layout and controls.
//
// The extension's isolated content script does the actual styling; the two
// talk through DOM CustomEvents with string payloads.
(() => {
  'use strict';

  const EP = Element.prototype;
  const DP = Document.prototype;

  let enabled = true;
  let intercept = true;
  let fakeEl = null; // element the site believes is fullscreen
  let forceNext = false; // next request comes from VidRez itself
  let lastGestureShift = false; // Shift held during last click/key => real fullscreen

  const signal = (target, type, detail) => {
    target.dispatchEvent(
      new CustomEvent(type, { bubbles: true, composed: true, detail: detail == null ? '' : String(detail) })
    );
  };

  // ---- remember Shift on the user gesture that triggers fullscreen
  const noteGesture = (e) => { lastGestureShift = !!e.shiftKey; };
  window.addEventListener('mousedown', noteGesture, true);
  window.addEventListener('pointerdown', noteGesture, true);
  window.addEventListener('keydown', noteGesture, true);

  // ---- settings from the content script
  document.addEventListener('vidrez:config', (e) => {
    try {
      const c = JSON.parse(e.detail);
      enabled = !!c.enabled;
      intercept = !!c.intercept;
    } catch (_) { /* ignore */ }
  });

  // What document.fullscreenElement must return: the element, or its
  // outermost shadow host when the element lives in a shadow tree.
  const visibleFakeElement = (doc) => {
    if (!fakeEl) return null;
    let el = fakeEl;
    let root = el.getRootNode();
    while (root && root !== doc && root.host) {
      el = root.host;
      root = el.getRootNode();
    }
    return root === doc ? el : null;
  };

  const fireChange = (target) => {
    const t = target && target.isConnected ? target : document;
    t.dispatchEvent(new Event('fullscreenchange', { bubbles: true, composed: true }));
    if ('onwebkitfullscreenchange' in document) {
      t.dispatchEvent(new Event('webkitfullscreenchange', { bubbles: true, composed: true }));
    }
    if ('onmozfullscreenchange' in document) {
      t.dispatchEvent(new Event('mozfullscreenchange', { bubbles: true, composed: true }));
    }
    // Players often re-measure on resize.
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  };

  const enterFake = (el) => {
    if (fakeEl === el) return;
    if (fakeEl) {
      const prev = fakeEl;
      fakeEl = null;
      signal(prev.isConnected ? prev : document, 'vidrez:exit');
    }
    fakeEl = el;
    signal(el, 'vidrez:enter');
    fireChange(el);
  };

  const exitFake = () => {
    if (!fakeEl) return false;
    const el = fakeEl;
    fakeEl = null;
    signal(el.isConnected ? el : document, 'vidrez:exit');
    fireChange(el);
    return true;
  };

  // ---- requestFullscreen (and legacy prefixed names)
  const wrapRequest = (name) => {
    const native = EP[name];
    if (typeof native !== 'function') return;
    const replacement = {
      [name](options) {
        const force = forceNext;
        forceNext = false;
        const useFake = force || (enabled && intercept && !lastGestureShift);
        if (!useFake) {
          signal(document, 'vidrez:native-pass');
          return native.call(this, options);
        }
        // Already in real fullscreen: leave it to the browser.
        if (nativeFsElement && nativeFsElement.call(document)) return native.call(this, options);
        enterFake(this);
        return name === 'requestFullscreen' ? Promise.resolve() : undefined;
      },
    }[name];
    Object.defineProperty(EP, name, { value: replacement, writable: true, configurable: true, enumerable: false });
  };

  // ---- exitFullscreen (and legacy prefixed names)
  const wrapExit = (name) => {
    const native = DP[name];
    if (typeof native !== 'function') return;
    const replacement = {
      [name]() {
        if (exitFake()) return name === 'exitFullscreen' ? Promise.resolve() : undefined;
        return native.call(this);
      },
    }[name];
    Object.defineProperty(DP, name, { value: replacement, writable: true, configurable: true, enumerable: false });
  };

  // ---- getters
  const wrapGetter = (name, make) => {
    const d = Object.getOwnPropertyDescriptor(DP, name);
    if (!d || typeof d.get !== 'function') return null;
    const nativeGet = d.get;
    Object.defineProperty(DP, name, { get: make(nativeGet), configurable: true, enumerable: d.enumerable });
    return nativeGet;
  };

  const nativeFsElement = wrapGetter('fullscreenElement', (g) => function () {
    return visibleFakeElement(this) || g.call(this);
  });
  ['mozFullScreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement'].forEach((n) =>
    wrapGetter(n, (g) => function () { return visibleFakeElement(this) || g.call(this); })
  );
  ['fullscreen', 'mozFullScreen', 'webkitIsFullScreen'].forEach((n) =>
    wrapGetter(n, (g) => function () { return !!visibleFakeElement(this) || g.call(this); })
  );
  ['fullscreenEnabled', 'mozFullScreenEnabled', 'webkitFullscreenEnabled'].forEach((n) =>
    wrapGetter(n, (g) => function () { return (enabled && intercept) || g.call(this); })
  );

  ['requestFullscreen', 'mozRequestFullScreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen'].forEach(wrapRequest);
  ['exitFullscreen', 'mozCancelFullScreen', 'webkitExitFullscreen', 'webkitCancelFullScreen'].forEach(wrapExit);

  // ---- commands from the content script
  // "Fill now": the event is dispatched on the element to fill.
  document.addEventListener('vidrez:request-fill', (e) => {
    const el = e.composedPath()[0];
    if (!(el instanceof Element)) return;
    forceNext = true;
    try {
      EP.requestFullscreen.call(el);
    } finally {
      forceNext = false;
    }
  }, true);

  document.addEventListener('vidrez:request-exit', () => {
    if (fakeEl) DP.exitFullscreen.call(document);
  }, true);
})();
