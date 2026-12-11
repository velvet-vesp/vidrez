# VidRez

A Firefox add-on that makes browser video fit your screen. It's built for ultrawide monitors, but works on any.

## What it does

**Fit modes** apply to every video on every site:

| Mode | Result |
|---|---|
| Normal | The site's own behaviour, black bars included |
| Upscale | Fills the frame edge to edge and keeps the shape; the top and bottom get cropped |
| Stretch | Fills the frame exactly; the picture is distorted but nothing is cropped |
| Custom | Your own width and height scale, e.g. 1.40× / 1.15× (part stretch, part crop) |

In Upscale and Custom mode, the **Pan** sliders choose which part of a cropped picture stays visible.

**Fullscreen in the window:** when you click a site's fullscreen button, the player fills the browser window instead of the whole screen. The site still believes it is fullscreen, so its controls and subtitles stay in fullscreen mode. You can also make it fill a part of the window:

- **Full**, **16:9**, **21:9** or **32:9** (the largest area of that shape that fits), or **Custom** (a width and height in % of the window)
- Placed **left**, **center** or **right**, with black around it

To use real fullscreen, hold **Shift** while clicking the fullscreen button, or turn the option off. **Esc** leaves the window fill.

On sites without a fullscreen button, use **Fill window with this video** in the panel, or the keyboard shortcut.

**Tabs and toolbars** (in the panel) controls Firefox's own tabs, address bar and toolbars while a video fills the window:

- **Show**: leave them as they are.
- **Hide** (default): hide them while the window keeps its size and position, which suits a split-screen ultrawide. This needs a one-time setup: click *one-time setup* in the panel, or see `setup/userChrome.css`. VidRez adds an invisible marker to the window title while the video fills the window, and that file tells Firefox to hide the toolbars while the marker is there.
  VidRez checks that the page actually got taller. If Firefox isn't loading `userChrome.css`, the panel's status line says so, and *Test now* on the setup page tells you whether it works, with a list of things to check if it doesn't.
- **Fullscreen**: put the whole Firefox window in fullscreen, like F11. No setup needed, but Firefox then covers the whole monitor.

In all three cases everything returns to normal when the video stops filling the window.

## Shortcuts

| Shortcut | Action |
|---|---|
| Alt+Shift+F | Fill the window with the current video (toggle) |
| Alt+Shift+M | Next fit mode |
| Alt+Shift+W | Open the panel |

To change them, go to `about:addons` → gear icon → *Manage Extension Shortcuts*.

## Install

**To try it** (it's removed when Firefox restarts):

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `manifest.json`, or the `.zip` file.

**To keep it installed:** Firefox only permanently installs signed add-ons. Signing is free:

1. Create an account at <https://addons.mozilla.org/developers/>.
2. Choose **Submit a New Add-on** → **On your own** (unlisted, so it's not public), and upload the zip.
3. Signing is automatic and usually takes minutes. Download the signed `.xpi` and drag it into Firefox.

Alternatively, Firefox Developer Edition or Nightly can install unsigned add-ons: set `xpinstall.signatures.required` to `false` in `about:config`.

Requires Firefox 140 or later.

## Notes and limits

- The add-on works in iframes, so embedded players fill the window too.
- A site that is turned off (in the panel) is matched by its own host name. A player embedded from another domain keeps working.
- Fit modes use a CSS transform on the `<video>` element. Sites with unusual player structures may need *Turn off on this site*.

## Files

- `content/main-world.js`: runs in the page; replaces the Fullscreen API so the site's fullscreen request becomes a window fill
- `content/content.js`: fit-mode maths, window-fill styling, iframe hand-off
- `background.js`: keyboard shortcuts; finds which frame holds the main video
- `popup/`: the settings panel
- `setup/`: the one-time setup page and `userChrome.css` for hiding Firefox's toolbars
