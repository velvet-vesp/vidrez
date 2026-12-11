// Shared settings defaults (loaded by the content script, popup and background).
// eslint-disable-next-line no-unused-vars
const WF_DEFAULTS = Object.freeze({
  enabled: true,
  // Fit mode: 'normal' | 'upscale' | 'stretch' | 'custom'
  mode: 'normal',
  // Custom mode: scale relative to the normal (letterboxed) size.
  customX: 1.4,
  customY: 1.15,
  // Which part stays visible when the picture is bigger than the frame (-1..1).
  panX: 0,
  panY: 0,
  // When a site asks for fullscreen, fill the browser window instead.
  intercept: true,
  // Firefox's tabs and toolbars while a video fills the window:
  // 'show' | 'hide' (window keeps its size; needs the userChrome.css setup)
  // | 'fullscreen' (the whole Firefox window goes fullscreen, like F11)
  browserUi: 'hide',
  // Size of the fill area: 'full' | '16:9' | '21:9' | '32:9' | 'custom'
  area: 'full',
  areaW: 50, // % of the window (custom area)
  areaH: 100,
  align: 'center', // 'left' | 'center' | 'right'
  disabledSites: [],
});

// eslint-disable-next-line no-unused-vars
const WF_MODES = ['normal', 'upscale', 'stretch', 'custom'];
// eslint-disable-next-line no-unused-vars
const WF_MODE_LABELS = { normal: 'Normal', upscale: 'Upscale', stretch: 'Stretch', custom: 'Custom' };
