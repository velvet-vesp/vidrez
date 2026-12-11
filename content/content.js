// VidRez — isolated content script (runs in every frame).
//
// 1. Fit modes: scales every <video> with a CSS transform so its picture is
//    letterboxed (normal), fills the frame keeping its shape (upscale), fills
//    the frame exactly (stretch) or uses your own X/Y scale (custom). The
//    "frame" is the fullscreen element, the browser-window fill area, or the
//    video's own box on a normal page.
// 2. Window fill: when the page script (main-world.js) reports a fake
//    fullscreen, the element is pinned to the browser window, or to a custom
//    area of it. Iframes pass the request up to their parent frame.
/* global WF_DEFAULTS, WF_MODE_LABELS */
(() => {
  'use strict';
  if (window.__vidrezLoaded) return;
  window.__vidrezLoaded = true;

  const isTop = window === window.top;
  const HOST = location.hostname;
  const MAX_Z = '2147483647';
  let S = { ...WF_DEFAULTS };

  const active = () => S.enabled && !(S.disabledSites || []).includes(HOST);

  // ------------------------------------------------------------------ DOM helpers
  // Parent across shadow-root boundaries.
  const parentOf = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
  const composedContains = (anc, el) => {
    for (let n = el; n; n = parentOf(n)) if (n === anc) return true;
    return false;
  };
  const shadowOf = (el) => el.openOrClosedShadowRoot || el.shadowRoot || null;
  const deepEach = (root, selector, cb) => {
    root.querySelectorAll(selector).forEach(cb);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const sr = shadowOf(n);
      if (sr) deepEach(sr, selector, cb);
    }
  };
  const viewportRect = () => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });
  const r3 = (n) => Math.round(n * 1000) / 1000;

  // ------------------------------------------------------------------ managed inline styles
  // Several features may style the same element; each one is an "owner".
  // Later owners in ORDER win. Styles are inline + !important and re-applied
  // if the site rewrites the style attribute; originals are restored on removal.
  const ORDER = ['page', 'anc', 'unclip', 'fill', 'fit'];
  const owners = new Map(); // el -> Map(owner -> props)
  const applied = new Map(); // el -> Map(prop -> {want, norm, prevValue, prevPriority})

  const styleObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      const recs = applied.get(m.target);
      if (!recs) continue;
      const st = m.target.style;
      for (const [p, rec] of recs) {
        if (st.getPropertyValue(p) !== rec.norm || st.getPropertyPriority(p) !== 'important') {
          // The site changed it: that is now the value to restore later.
          rec.prevValue = st.getPropertyValue(p);
          rec.prevPriority = st.getPropertyPriority(p);
          st.setProperty(p, rec.want, 'important');
          rec.norm = st.getPropertyValue(p);
        }
      }
    }
  });

  const syncStyles = (el, wanted) => {
    let recs = applied.get(el);
    if (!recs) {
      if (!Object.keys(wanted).length) return;
      recs = new Map();
      applied.set(el, recs);
      styleObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
    }
    const st = el.style;
    for (const [p, v] of Object.entries(wanted)) {
      let rec = recs.get(p);
      if (!rec) {
        rec = { want: null, norm: null, prevValue: st.getPropertyValue(p), prevPriority: st.getPropertyPriority(p) };
        recs.set(p, rec);
      }
      if (rec.want === v && st.getPropertyValue(p) === rec.norm && st.getPropertyPriority(p) === 'important') continue;
      st.setProperty(p, v, 'important');
      rec.want = v;
      rec.norm = st.getPropertyValue(p);
    }
    for (const [p, rec] of [...recs]) {
      if (p in wanted) continue;
      recs.delete(p);
      if (rec.prevValue) st.setProperty(p, rec.prevValue, rec.prevPriority);
      else st.removeProperty(p);
    }
    if (!recs.size) applied.delete(el);
  };

  const setStyles = (el, owner, props) => {
    let om = owners.get(el);
    if (!om) {
      if (!props) return;
      om = new Map();
      owners.set(el, om);
    }
    if (props) om.set(owner, props);
    else om.delete(owner);
    const merged = {};
    for (const o of ORDER) if (om.has(o)) Object.assign(merged, om.get(o));
    if (!om.size) owners.delete(el);
    syncStyles(el, merged);
  };

  // ------------------------------------------------------------------ videos
  const videos = new Set();
  const fitState = new WeakMap(); // video -> {tx, ty}
  let unclipped = new Set();
  let scheduled = false;

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  };
  const resizeObserver = new ResizeObserver(schedule);

  const track = (v) => {
    if (videos.has(v)) return;
    videos.add(v);
    for (const t of ['loadedmetadata', 'resize', 'play']) v.addEventListener(t, schedule);
    resizeObserver.observe(v);
    schedule();
  };
  const untrack = (v) => {
    videos.delete(v);
    resizeObserver.unobserve(v);
    clearFit(v);
  };

  for (const t of ['loadedmetadata', 'play', 'playing']) {
    document.addEventListener(t, (e) => {
      if (e.target && e.target.tagName === 'VIDEO') track(e.target);
    }, true);
  }

  const scanLight = () => {
    for (const v of document.getElementsByTagName('video')) track(v);
  };
  const scanDeep = () => {
    if (document.documentElement) deepEach(document, 'video', track);
  };

  const visibleArea = (v) => {
    const r = layoutRect(v);
    const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  };
  // The video the user most likely means: big, visible, playing.
  const bestVideo = (within = null) => {
    let best = null;
    let bestScore = 0;
    for (const v of videos) {
      if (!v.isConnected || v.offsetWidth < 120 || v.offsetHeight < 68) continue;
      if (within && !composedContains(within, v)) continue;
      const score = visibleArea(v) * (v.paused ? 1 : 2) * (v.readyState > 0 ? 1 : 0.5);
      if (score > bestScore) { best = v; bestScore = score; }
    }
    return best ? { video: best, score: bestScore } : null;
  };

  // Outermost wrapper that is (almost) the same size as the video: usually
  // the player, including its controls and subtitles.
  // In a site's own fullscreen layout (fitsWindow), the player is usually
  // larger than the video, so take the outermost wrapper that still fits in
  // the window instead.
  // The video's box as laid out by the page, ignoring VidRez's own scaling.
  const layoutRect = (v) => {
    const r = v.getBoundingClientRect();
    const st = fitState.get(v);
    if (!st) return r;
    const w = v.offsetWidth;
    const h = v.offsetHeight;
    const cx = r.left + r.width / 2 - st.tx;
    const cy = r.top + r.height / 2 - st.ty;
    return { left: cx - w / 2, top: cy - h / 2, width: w, height: h, right: cx + w / 2, bottom: cy + h / 2 };
  };

  const playerContainerFor = (v, fitsWindow = false) => {
    const vr = layoutRect(v);
    const va = Math.max(1, vr.width * vr.height);
    const vp = viewportRect();
    let best = v;
    for (let el = parentOf(v); el && el !== document.body && el !== document.documentElement; el = parentOf(el)) {
      const r = el.getBoundingClientRect();
      if (fitsWindow) {
        // Accept wrappers about the size of the video, or exactly the size of
        // the window (the site's own fullscreen layout); stop at anything
        // else, such as a page column that also holds other content.
        const windowSized = Math.abs(r.width - vp.width) <= 2 && Math.abs(r.height - vp.height) <= 2;
        if (!windowSized && r.width * r.height > va * 1.25) break;
        if (r.width >= vr.width - 2 && r.height >= vr.height - 2) best = el;
        continue;
      }
      if (r.width * r.height > va * 1.25) break;
      if (r.width >= vr.width * 0.9 && r.height >= vr.height * 0.9) best = el;
    }
    return best;
  };

  // ------------------------------------------------------------------ fit modes
  // The area the picture should be fitted to, or null for "its own box".
  const isPage = (el) => el === document.documentElement || el === document.body;
  const frameFor = (v) => {
    if (fill && fill.el && composedContains(fill.el, v)) {
      return { rect: fill.rect, container: fill.el === v ? null : fill.el };
    }
    // Whole page "fullscreen" and the site lays out its player itself.
    if (fill && fill.pageLevel && !fill.el && v === fill.mainVideo) {
      return { rect: viewportRect(), container: null };
    }
    const fs = document.fullscreenElement;
    if (fs && isPage(fs)) {
      const best = bestVideo();
      return best && best.video === v ? { rect: viewportRect(), container: null } : null;
    }
    if (fs && composedContains(fs, v)) {
      return fs === v
        ? { rect: viewportRect(), container: null }
        : { rect: fs.getBoundingClientRect(), container: fs };
    }
    return null;
  };

  const clearFit = (v) => {
    setStyles(v, 'fit', null);
    fitState.delete(v);
  };

  // Returns the ancestors that must not clip the scaled video.
  const applyFit = (v) => {
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const ew = v.offsetWidth;
    const eh = v.offsetHeight;
    if (!active() || S.mode === 'normal' || !vw || !vh || ew < 16 || eh < 16) {
      clearFit(v);
      return null;
    }
    const r = v.getBoundingClientRect();
    if (!r.width || !r.height) {
      clearFit(v);
      return null;
    }
    const st = fitState.get(v) || { tx: 0, ty: 0 };
    // Centre of the untransformed box (scaling is about the centre).
    const cx = r.left + r.width / 2 - st.tx;
    const cy = r.top + r.height / 2 - st.ty;
    const frame = frameFor(v);
    const fr = frame ? frame.rect : { left: cx - ew / 2, top: cy - eh / 2, width: ew, height: eh };
    const fw = fr.width;
    const fh = fr.height;
    if (fw < 1 || fh < 1) {
      clearFit(v);
      return null;
    }

    // Size of the picture as the page currently draws it inside the box.
    let cw;
    let ch;
    const objectFit = getComputedStyle(v).objectFit;
    if (objectFit === 'fill') {
      cw = ew; ch = eh;
    } else if (objectFit === 'none') {
      cw = vw; ch = vh;
    } else {
      let s = objectFit === 'cover' ? Math.max(ew / vw, eh / vh) : Math.min(ew / vw, eh / vh);
      if (objectFit === 'scale-down') s = Math.min(1, s);
      cw = vw * s; ch = vh * s;
    }

    // Size we want the picture to have.
    let tw;
    let th;
    if (S.mode === 'upscale') {
      const s = Math.max(fw / vw, fh / vh);
      tw = vw * s; th = vh * s;
    } else if (S.mode === 'stretch') {
      tw = fw; th = fh;
    } else {
      const s = Math.min(fw / vw, fh / vh);
      tw = vw * s * S.customX; th = vh * s * S.customY;
    }

    const sx = tw / cw;
    const sy = th / ch;
    // Centre the picture in the frame, then pan inside the overflow.
    const ox = Math.max(0, (tw - fw) / 2);
    const oy = Math.max(0, (th - fh) / 2);
    const tx = fr.left + fw / 2 - cx - S.panX * ox;
    const ty = fr.top + fh / 2 - cy - S.panY * oy;

    if (Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002 && Math.abs(tx) < 0.5 && Math.abs(ty) < 0.5) {
      clearFit(v);
      return null;
    }

    // Clip to the frame, expressed in the video's own (untransformed) coordinates.
    const ccx = cx + tx;
    const ccy = cy + ty;
    const left = ew / 2 + (fr.left - ccx) / sx;
    const right = ew / 2 + (fr.left + fw - ccx) / sx;
    const top = eh / 2 + (fr.top - ccy) / sy;
    const bottom = eh / 2 + (fr.top + fh - ccy) / sy;
    const inset = [top, ew - right, eh - bottom, left].map((n) => `${r3(Math.max(0, n))}px`).join(' ');

    setStyles(v, 'fit', {
      'transform-origin': '50% 50%',
      transform: `translate(${r3(tx)}px, ${r3(ty)}px) scale(${r3(sx)}, ${r3(sy)})`,
      'clip-path': `inset(${inset})`,
    });
    fitState.set(v, { tx: r3(tx), ty: r3(ty) });

    if (!frame || !frame.container) return null;
    const list = [];
    for (let el = parentOf(v); el && el !== frame.container; el = parentOf(el)) list.push(el);
    return list;
  };

  const update = () => {
    scheduled = false;
    if (fill) repin();
    const unclip = new Set();
    for (const v of [...videos]) {
      if (!v.isConnected) {
        untrack(v);
        continue;
      }
      const list = applyFit(v);
      if (list) list.forEach((el) => unclip.add(el));
    }
    for (const el of unclipped) if (!unclip.has(el)) setStyles(el, 'unclip', null);
    for (const el of unclip) {
      if (!unclipped.has(el)) setStyles(el, 'unclip', { overflow: 'visible', contain: 'none', 'clip-path': 'none' });
    }
    unclipped = unclip;
  };

  // ------------------------------------------------------------------ window fill
  // el: the element pinned to the window (null while the site lays out the
  // page itself); mainVideo: the video being shown; pageLevel: the site made
  // the whole page "fullscreen" (or moved its player out of the element).
  let fill = null; // { el, rect, childWin, ancestors, pageLevel, mainVideo }

  // Only the top frame uses the custom area; inner frames fill their own window.
  const areaRect = () => {
    const vp = viewportRect();
    if (!isTop || S.area === 'full') return vp;
    let w;
    let h;
    if (S.area === 'custom') {
      w = (vp.width * Math.min(100, Math.max(10, S.areaW))) / 100;
      h = (vp.height * Math.min(100, Math.max(10, S.areaH))) / 100;
    } else {
      const [a, b] = String(S.area).split(':').map(Number);
      const ratio = a / b || 16 / 9;
      w = Math.min(vp.width, vp.height * ratio);
      h = w / ratio;
    }
    w = Math.round(w);
    h = Math.round(h);
    let left = Math.round((vp.width - w) / 2);
    if (S.align === 'left') left = 0;
    else if (S.align === 'right') left = vp.width - w;
    return { left, top: Math.round((vp.height - h) / 2), width: w, height: h };
  };

  const ANCESTOR_STYLE = {
    transform: 'none', translate: 'none', scale: 'none', rotate: 'none',
    filter: 'none', 'backdrop-filter': 'none', perspective: 'none',
    contain: 'none', 'container-type': 'normal', 'will-change': 'auto',
    'content-visibility': 'visible', 'clip-path': 'none', mask: 'none',
    'z-index': MAX_Z,
  };

  const layoutFill = () => {
    if (!fill) return;
    const r = areaRect();
    fill.rect = r;
    if (!fill.el) return;
    const vp = viewportRect();
    const partial = r.width < vp.width - 1 || r.height < vp.height - 1;
    setStyles(fill.el, 'fill', {
      position: 'fixed',
      left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
      right: 'auto', bottom: 'auto', margin: '0',
      'min-width': '0', 'min-height': '0', 'max-width': 'none', 'max-height': 'none',
      'aspect-ratio': 'auto', 'box-sizing': 'border-box', border: '0', 'border-radius': '0',
      'z-index': MAX_Z, transform: 'none', translate: 'none', scale: 'none', rotate: 'none',
      visibility: 'visible', opacity: '1', 'background-color': '#000',
      // Black out the rest of the window when using a smaller area.
      'box-shadow': partial ? '0 0 0 100vmax #000' : 'none',
    });
  };

  const unpin = () => {
    if (fill.el) setStyles(fill.el, 'fill', null);
    for (const a of fill.ancestors) setStyles(a, 'anc', null);
    fill.el = null;
    fill.ancestors = [];
  };

  const pin = (el) => {
    unpin();
    fill.el = el;
    for (let a = parentOf(el); a; a = parentOf(a)) {
      setStyles(a, 'anc', ANCESTOR_STYLE);
      fill.ancestors.push(a);
    }
    layoutFill();
  };

  const hidePageScroll = (on) => {
    for (const el of [document.documentElement, document.body]) {
      if (el) setStyles(el, 'page', on ? { overflow: 'hidden' } : null);
    }
  };

  // Keep the window fill on the video the user is watching, even when the
  // site moves its player into another container for its fullscreen layout.
  const repin = () => {
    if (!fill || fill.childWin) return;
    if (!fill.mainVideo || !fill.mainVideo.isConnected) {
      const best = bestVideo(fill.pageLevel ? null : fill.el);
      fill.mainVideo = best ? best.video : null;
    }
    const v = fill.mainVideo;
    if (!fill.pageLevel) {
      if (!v || !fill.el || composedContains(fill.el, v)) return;
      fill.pageLevel = true; // the site moved the player out of the element
    }
    if (!v || S.area === 'full' || !isTop) {
      // The site's own fullscreen layout already fills the window.
      if (fill.el) unpin();
      return;
    }
    if (fill.el && composedContains(fill.el, v)) return;
    pin(playerContainerFor(v, true));
    // Let the site re-measure its player for the new size.
    window.dispatchEvent(new Event('resize'));
  };

  // Top frame only: ask the background script to hide Firefox's tabs and
  // toolbars (or make the whole window fullscreen) while the video fills it.
  let browserUiApplied = 'show';
  let uiCheckTimer = 0;
  const setBrowserUi = (on) => {
    if (!isTop) return;
    const want = on && active() ? S.browserUi : 'show';
    if (want === browserUiApplied) return;
    browserUiApplied = want;
    const before = window.innerHeight;
    browser.runtime.sendMessage({ cmd: 'browser-ui', how: want }).catch(() => {});
    // When Firefox really hides its toolbars, this page gets taller.
    clearTimeout(uiCheckTimer);
    if (want === 'hide') {
      uiCheckTimer = setTimeout(() => {
        if (browserUiApplied !== 'hide' || !fill || document.hidden) return;
        const ok = window.innerHeight > before + 10;
        browser.runtime.sendMessage({ cmd: 'browser-ui-check', ok }).catch(() => {});
      }, 1500);
    }
  };

  const enterFill = (target, childWin = null) => {
    if (fill) leaveFill(false, true);
    const pageLevel = !childWin && isPage(target);
    fill = { el: null, childWin, rect: areaRect(), ancestors: [], pageLevel, mainVideo: null };
    hidePageScroll(true);
    if (pageLevel) {
      // The site made the whole page "fullscreen" and re-lays it out itself.
      repin();
      setTimeout(schedule, 300);
    } else {
      const best = childWin ? null : bestVideo(target);
      fill.mainVideo = best ? best.video : null;
      pin(target);
    }
    if (!isTop) window.parent.postMessage('vidrez:child-enter', '*');
    browserUiApplied = 'show'; // always (re)send when a fill starts
    setBrowserUi(true);
    schedule();
  };

  const leaveFill = (notifyParent = true, switching = false) => {
    if (!fill) return;
    unpin();
    hidePageScroll(false);
    fill = null;
    if (notifyParent && !isTop) window.parent.postMessage('vidrez:child-exit', '*');
    if (!switching) setBrowserUi(false);
    schedule();
  };

  // Ask whoever owns the fake fullscreen to end it, so the site is told too.
  const requestExit = () => {
    if (!fill) return;
    if (fill.childWin) {
      fill.childWin.postMessage('vidrez:exit-request', '*');
      return;
    }
    document.dispatchEvent(new CustomEvent('vidrez:request-exit'));
    if (fill && !fill.childWin) leaveFill(); // page script unavailable
  };

  const toggleFill = () => {
    if (fill) {
      requestExit();
      return;
    }
    const best = bestVideo();
    if (!best) return;
    const target = playerContainerFor(best.video);
    target.dispatchEvent(new CustomEvent('vidrez:request-fill', { bubbles: true, composed: true }));
    if (!fill) enterFill(target); // page script unavailable
  };

  const frameElementFor = (win) => {
    let found = null;
    deepEach(document, 'iframe, frame', (f) => {
      if (!found && f.contentWindow === win) found = f;
    });
    return found;
  };

  // Page script -> content script
  document.addEventListener('vidrez:enter', (e) => {
    const el = e.composedPath()[0];
    if (el instanceof Element || el === document) enterFill(el === document ? document.documentElement : el);
  }, true);
  document.addEventListener('vidrez:exit', () => {
    if (fill && !fill.childWin) leaveFill();
  }, true);

  // Frame <-> frame
  window.addEventListener('message', (e) => {
    if (typeof e.data !== 'string' || !e.data.startsWith('vidrez:')) return;
    if (e.data === 'vidrez:child-enter') {
      const f = frameElementFor(e.source);
      if (f) enterFill(f, e.source);
    } else if (e.data === 'vidrez:child-exit') {
      if (fill && fill.childWin === e.source) leaveFill();
    } else if (e.data === 'vidrez:exit-request' && e.source === window.parent) {
      requestExit();
    }
  });

  // Esc leaves the window fill, like real fullscreen.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fill && !e.defaultPrevented) requestExit();
  }, true);

  // Real fullscreen started by the browser itself (e.g. the fullscreen button
  // of built-in <video controls>): turn it into a window fill as well.
  let nativeAllowedUntil = 0;
  let lastGestureShift = false;
  const noteGesture = (e) => { lastGestureShift = !!e.shiftKey; };
  window.addEventListener('mousedown', noteGesture, true);
  window.addEventListener('keydown', noteGesture, true);
  document.addEventListener('vidrez:native-pass', () => { nativeAllowedUntil = Date.now() + 3000; }, true);
  document.addEventListener('fullscreenchange', () => {
    const fs = document.fullscreenElement;
    if (fs && fs.tagName === 'VIDEO' && !fill && active() && S.intercept &&
        !lastGestureShift && Date.now() > nativeAllowedUntil) {
      document.exitFullscreen().then(() => {
        fs.dispatchEvent(new CustomEvent('vidrez:request-fill', { bubbles: true, composed: true }));
        if (!fill) enterFill(fs);
      }, () => {});
    }
    schedule();
  }, true);

  // Coming back to this tab: hide the toolbars again if the video still fills it.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && fill && isTop) {
      browserUiApplied = 'show';
      setBrowserUi(true);
    }
  });

  window.addEventListener('resize', () => {
    if (fill) {
      layoutFill();
      repin();
    }
    schedule();
  });

  // ------------------------------------------------------------------ on-screen message
  let osdEl = null;
  let osdTimer = 0;
  const showOsd = (text) => {
    const best = bestVideo();
    if (!best) return;
    const fs = document.fullscreenElement;
    let host = document.documentElement;
    if (fs && fs.tagName !== 'VIDEO' && fs.tagName !== 'IFRAME') host = fs;
    else if (fill && fill.el && !['VIDEO', 'IFRAME'].includes(fill.el.tagName)) host = fill.el;
    const fr = frameFor(best.video);
    const r = fr ? fr.rect : best.video.getBoundingClientRect();
    if (!osdEl) {
      osdEl = document.createElement('div');
      const sr = osdEl.attachShadow({ mode: 'closed' });
      sr.innerHTML = '<style>:host{all:initial}div{font:600 15px/1.2 system-ui,sans-serif;color:#fff;' +
        'background:rgba(12,14,16,.82);border:1px solid rgba(52,211,153,.6);padding:8px 14px;' +
        'border-radius:10px;letter-spacing:.2px;box-shadow:0 4px 18px rgba(0,0,0,.4)}</style><div></div>';
      osdEl._label = sr.querySelector('div');
    }
    osdEl._label.textContent = text;
    osdEl.style.cssText = `all:initial;position:fixed;z-index:${MAX_Z};pointer-events:none;` +
      `left:${Math.max(0, r.left) + 24}px;top:${Math.max(0, r.top) + 24}px;`;
    host.appendChild(osdEl);
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => osdEl && osdEl.remove(), 1300);
  };

  // ------------------------------------------------------------------ settings
  const pushConfig = () => {
    document.dispatchEvent(new CustomEvent('vidrez:config', {
      detail: JSON.stringify({ enabled: active(), intercept: S.intercept }),
    }));
  };

  browser.storage.local.get(null).then((stored) => {
    S = { ...WF_DEFAULTS, ...stored };
    pushConfig();
    schedule();
  }, () => {});

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [k, c] of Object.entries(changes)) {
      S[k] = 'newValue' in c ? c.newValue : WF_DEFAULTS[k];
    }
    pushConfig();
    if (fill && !active()) requestExit();
    if (fill) setBrowserUi(true);
    if (fill) {
      layoutFill();
      repin();
    }
    schedule();
  });

  // ------------------------------------------------------------------ messages from the extension
  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg.cmd !== 'string') return undefined;
    if (msg.cmd === 'probe') {
      const best = active() ? bestVideo() : null;
      browser.runtime.sendMessage({
        cmd: 'probe-result',
        nonce: msg.nonce,
        score: best ? best.score : 0,
        filling: !!fill && !fill.childWin,
      }).catch(() => {});
    } else if (msg.cmd === 'toggle-fill') {
      if (active()) toggleFill();
    } else if (msg.cmd === 'exit-fill') {
      requestExit();
    } else if (msg.cmd === 'osd') {
      if (active()) showOsd(msg.text || WF_MODE_LABELS[S.mode]);
    }
    return undefined;
  });

  // ------------------------------------------------------------------ housekeeping
  let tick = 0;
  setInterval(() => {
    if (document.hidden) return;
    tick += 1;
    scanLight();
    if (tick % 5 === 0) scanDeep();
    if (fill && !fill.pageLevel && fill.el && !fill.el.isConnected) {
      if (fill.childWin) leaveFill();
      else requestExit();
    }
  }, 1000);

  const start = () => {
    scanLight();
    scanDeep();
    schedule();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
