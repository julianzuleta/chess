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
| `kindle.html`, `kindle.js`, `kindle/`, `tools/` | Kindle mode (`?kindle`), see below |
| `test/` | node tests, never shipped: `engine.test.js`, `ai-ladder.js`, UI tests `ui-test.js` / `ui-bot.js` (need `playwright-core` + a Chromium, see `ui-lib.js`) |

## Using it
Setup panel (first visit and "New game"): vs Computer (White / Black / Random, level 1-20) or Two players (optional auto-flip). Tap a piece then a square, or drag. `Flip` (or the `F` key) turns the board around at any time; the pieces jump straight to their new squares (no animation) and stay upright. **Review**: tap any move in the list, use the `‹` `›` buttons, or press the left/right arrow keys to step through every position of the game (the board is read-only while you look back; the status line shows what you are viewing and a `Live` button jumps back; a bot reply that arrives meanwhile is added to the list without moving the board; Undo leaves review first). Undo takes back one move (two players) or to your previous turn (vs computer). Resign asks for a second tap. The game in progress and your last settings are restored on reload.

## Look & feel
* Board squares: light `#EBECD0`, dark `#739552` (CSS variables `--lt` / `--dk` in `index.html`; same in the light and dark page themes).
* Pieces: 12 hand-supplied SVGs, inlined as `<symbol id="wK">…<symbol id="bP">` (colour + type, same names the engine uses) and drawn with `<use>`. Each piece carries its own fill/stroke, so no CSS recolouring is involved.
* Credit: the artwork looks like Colin M. L. Burnett's Staunton set from Wikimedia Commons (licensed CC BY-SA 3.0 / BSD / GPL). If that is its source, keep this credit and honour the license terms when publishing.
* App icon: `node test/make-icons.js` (needs `RESVG=/path/to/@resvg/resvg-js`) rebuilds `icon.svg` and the PNGs from the white knight symbol.

## Kindle mode
Open `https://<your-host>/?kindle` (or `index.html?kindle`) on the Kindle's experimental browser (built for the 8th-gen Kindle, 800x600 16-grey e-ink). A one-line script at the top of `index.html` redirects to `kindle.html?kindle`; visitors without the flag get exactly the normal app. Bookmark the `?kindle` URL on the device.

What is different (everything else - rules, 20 levels, tiers, two-player mode, review, undo/resign, saved game - works as in the normal app):
* One self-contained page (`kindle.html`, inline CSS, one script `kindle.js?v=<hash>`, no service worker, no Web Worker). The computer thinks **synchronously** on the main thread, capped at `KindleAI.MAX_MS` (3 s) per move, so the page is unresponsive while it thinks; "Computer is thinking..." is static text.
* Pure black/white/grey (multiples of 17), highlights are **borders and shapes** (selected = thick border, last move = dashed border, legal moves = dots / capture rings, king in check = double border), no animation, no scrolling, no hover; everything is repainted only where it changed (a move touches the two squares, the highlights and a few text nodes).
* Tap a piece, then tap its target square (no dragging, no keyboard). New game is an in-page panel (big toggle buttons, `-` / `+` for the level). Promotion is a row of four buttons over the board. Flip is instant and pieces stay upright. Review: tap a move label, or the arrow buttons; **Live** jumps back.
* Layout is computed in integer pixels from `window.innerWidth/innerHeight` (portrait and landscape) and re-checked on `resize`/`orientationchange` and every 1.5 s. The game is saved in `localStorage` under `chess.k1` (the normal app uses `chess.v1`).
* Pieces are 96x96 greyscale PNG data URIs (`kindle/pieces.js`, same art as the normal app).

Debugging on the device: `?kindle&debug` puts a diagnostics block above the game (user agent, `innerWidth x innerHeight`, `screen`, `devicePixelRatio`, `typeof` Worker / Int8Array / localStorage / bind / defineProperty ..., the layout the app chose, timing of the last computer move; scroll down to the board). Script errors are always shown on screen (`message`, `file:line`, user agent) and a watchdog says so if `kindle.js` has not started after 5 s.

Build and test (dev tools, never shipped):
```
npm i --prefix /tmp/kindle-build @babel/core@7 @babel/preset-env@7 acorn@8      # once; also: npm i --prefix /tmp/kindle-ui acorn (lint)
node tools/build-kindle.js            # kindle.js = shim + Babel(engine.js) + Babel(ai.js) + kindle/pieces.js + kindle/app.js   (--check to verify it is fresh)
RESVG=/path/to/@resvg/resvg-js node tools/make-kindle-pieces.js    # only if the piece art in index.html changes -> kindle/pieces.js
node stamp.js                         # rewrites kindle.js?v=<hash> in kindle.html and the sw.js VERSION; prints a "kindle first load" line
node test/kindle-lint.js              # static checks: forbidden CSS / HTML5 tags / ES6+ syntax / builtins / DOM APIs in kindle.html, kindle/app.js, kindle/pieces.js
NODE_PATH=<playwright-core>/node_modules CHROME=/path/to/chrome node test/ui-kindle.js     # taps through a whole game in headless Chromium with the "old world" emulated
node test/kindle-core.test.js         # bundle in a stripped JS world (core), plus  node test/kindle-es5.js
```
`kindle.html` and `kindle.js` are in `stamp.js`'s hash (so a kindle-only change still refreshes the cached copy a desktop `?kindle` visitor's service worker may hold) but **not** in `sw.js`'s precache list: normal visitors never download them. `_headers`: `kindle.html` is `no-cache`, `kindle.js` is immutable (it is always requested as `kindle.js?v=<content hash>`).

Assumptions / known limits (nothing about the browser could be verified from here; the code never uses anything beyond ES5 + the DOM basics listed in `KINDLE.md`):
* If the browser ignores `<meta name="viewport" content="width=device-width">` and reports a ~980 px wide viewport, the page will be laid out for that width and scaled down; `?kindle&debug` shows what it reports.
* A quick second tap might be treated as a double-tap zoom by some WebKit builds; if so, wait for the selection dots before tapping the target.
* Level 17-20 will play noticeably weaker than on a desktop because of the 3 s cap, and the page is frozen while the computer thinks.
* `localStorage` may be unavailable or cleared by the browser: the game then simply is not resumed.
* Coordinates (a-h, 1-8) are drawn at 12-16 px (everything else is >= 16 px; the in-game buttons are a compact 38-42 px tall so the board gets the room); the glyphs used are Latin-1/General Punctuation only (the arrows on the review buttons are drawn with CSS borders).
