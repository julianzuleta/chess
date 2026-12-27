# Chess

Tiny offline-first chess PWA: play the computer (20 levels, Beginner to Expert) or take turns on one device.
No framework, no build step, no network calls. First load is about 20 KB gzipped (HTML+CSS+piece art, rules engine, UI); after the first visit every load comes from the service-worker cache.

## Run locally
```
cd chess && python3 -m http.server 8000     # any static server works; open http://localhost:8000/
```
Service workers and Web Workers need `http(s)://` (localhost counts); `file://` will not work.

## Deploy
```
node stamp.js          # ALWAYS, after any change to a shipped file (use `node stamp.js --check` in CI)
```
then upload the folder as-is to any static host (Netlify, Cloudflare Pages, GitHub Pages, S3...). `_headers` is read by Netlify and Cloudflare Pages.
Do not upload `test/`, `ARCHITECTURE.md` or this file (harmless if you do).

## How caching works
* `sw.js` precaches the whole app (`./`, `index.html`, `engine.js`, `app.js`, `ai.js`, manifest, icons) into a cache named after `const VERSION='chess-<hash>'`, then answers every same-origin GET cache-first. Reloads and offline use need zero network; any navigation falls back to the cached `index.html`.
* `stamp.js` hashes every shipped file and rewrites that one `VERSION` line. A new hash means a byte-different `sw.js`, so browsers install it, re-download everything (bypassing the HTTP cache), delete the old cache on activate and take over (`skipWaiting` + `clients.claim`). The page is never reloaded behind the user's back: a game in progress keeps running and the new version is used from the next navigation. (A lazily loaded `ai.js` created after an update comes from the new cache; keep engine/ai/app changes protocol-compatible within one deploy.)
* First-install precaching reuses the HTTP cache (the page just downloaded those files); updates use `cache: 'reload'`.
* `_headers`: `index.html`, `sw.js`, JS and manifest are `no-cache` (revalidate, ETag makes it a ~300 byte 304) because they are not fingerprinted; icons are immutable. The service worker makes these irrelevant after the first visit.
* Dev tip: while editing, tick "Update on reload" / "Bypass for network" in DevTools > Application > Service Workers, or run `node stamp.js` after each edit.

## Files
| file | what |
|---|---|
| `index.html` | shell, inline critical CSS (light/dark, reduced motion), inline SVG piece sprite; board skeleton paints before any JS |
| `engine.js` | rules engine (`Chess`), shared by the page and the worker; see `ARCHITECTURE.md` for the API |
| `ai.js` | Web Worker bot, 20 levels; created lazily on the first computer game |
| `app.js` | UI + game controller (board, drag/tap input, flip, setup, undo/resign, persistence, SW registration) |
| `sw.js` | service worker (precache + cache-first) |
| `stamp.js` | content-hash versioning + size report: `node stamp.js` |
| `manifest.webmanifest`, `icon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable.png`, `apple-touch-icon.png` | installable PWA metadata and icons (`node test/make-icons.js` regenerates them) |
| `_headers` | cache headers for Netlify / Cloudflare Pages |
| `test/` | node tests, never shipped: `engine.test.js`, `ai-ladder.js`, UI tests `ui-test.js` / `ui-bot.js` (need `playwright-core` + a Chromium, see `ui-lib.js`) |

## Using it
Setup panel (first visit and "New game"): vs Computer (White / Black / Random, level 1-20) or Two players (optional auto-flip). Tap a piece then a square, or drag. `Flip` (or the `F` key) turns the board around at any time; the pieces jump straight to their new squares (no animation) and stay upright. **Review**: tap any move in the list, use the `‹` `›` buttons, or press the left/right arrow keys to step through every position of the game (the board is read-only while you look back; the status line shows what you are viewing and a `Live` button jumps back; a bot reply that arrives meanwhile is added to the list without moving the board; Undo leaves review first). Undo takes back one move (two players) or to your previous turn (vs computer). Resign asks for a second tap. The game in progress and your last settings are restored on reload.

## Look & feel
* Board squares: light `#EBECD0`, dark `#739552` (CSS variables `--lt` / `--dk` in `index.html`; same in the light and dark page themes).
* Pieces: 12 hand-supplied SVGs, inlined as `<symbol id="wK">…<symbol id="bP">` (colour + type, same names the engine uses) and drawn with `<use>`. Each piece carries its own fill/stroke, so no CSS recolouring is involved.
* Credit: the artwork looks like Colin M. L. Burnett's Staunton set from Wikimedia Commons (licensed CC BY-SA 3.0 / BSD / GPL). If that is its source, keep this credit and honour the license terms when publishing.
* App icon: `node test/make-icons.js` (needs `RESVG=/path/to/@resvg/resvg-js`) rebuilds `icon.svg` and the PNGs from the white knight symbol.
