# Kindle mode (`?kindle`) — contract

Goal: `…/index.html?kindle` (or `…/?kindle`) gives a version of the app that works in the **experimental browser of the
Amazon Kindle 8th generation (2016 Kindle Basic)**. Nothing changes for visitors without the flag.

## How it is switched on
`index.html` gets ONE tiny ES3-safe inline `<script>` as the first thing in `<head>`:
`if(/[?&]kindle(&|=|$)/.test(location.search))location.replace('kindle.html'+location.search)`.
`kindle.html` is a separate, self-contained page (inline CSS, one script `kindle.js?v=<stamp>`). The normal app
(`index.html`, `engine.js`, `ai.js`, `app.js`, `sw.js`, tests) must keep behaving exactly as before.

## What we know / assume about the target (web lookup was NOT possible — treat all of this as unverified)
Device: 6" 167 ppi, **800×600, 16-level greyscale e-ink**, touch, ~1 GHz ARM, 512 MB RAM, Wi-Fi only.
Browser: very old WebKit (UA probably `…AppleWebKit/531.2+ … Version/5.0 Safari/533.2+ Kindle/3.0+`, i.e. Safari 4/5.0 era).
Design for the **lowest common denominator**:

**JavaScript** — ES5 syntax only (the old engine throws a SyntaxError on `const/let`, arrows, template literals, classes,
spread, destructuring, default params, trailing commas in calls, getters via `class`…). Assume these do NOT exist:
`Function.prototype.bind`, typed arrays (`Int8Array`…), `Map/Set/WeakMap/Symbol/Promise`, `Object.assign`,
`Array.from/of/fill/find/findIndex/includes`, `String.includes/startsWith/endsWith/repeat/padStart/trim`,
`Math.imul/trunc/sign/hypot/clz32`, `Number.isInteger`, `Array.isArray`, `Object.keys`, `performance.now`,
`requestAnimationFrame`, `Element.classList/dataset/closest/matches`, `Worker`, `serviceWorker`, Pointer Events,
`fetch`. Assume available: ES5 core Array extras (`forEach/map/filter/indexOf`), `JSON`, `Date.now`,
`getElementById/querySelector`, `addEventListener`, `click` events from taps, `localStorage` (may throw → try/catch),
`window.innerWidth/innerHeight`, `setTimeout/setInterval`. `Object.defineProperty` on plain objects: do not assume
(accessors via `__defineGetter__` fallback in the shim).

**CSS** — hand-written, conservative: no custom properties, `calc()`, `vw/vh/rem`, flexbox/grid (use floats,
`display:inline-block`, `table`, absolute px), gradients, transforms, transitions, animations, `position:fixed`,
inner scrolling (`overflow:auto/scroll`), `@supports`, `inset`. Use both `-webkit-` and plain forms for `border-radius`
and `box-sizing`. No HTML5 sectioning elements (`main/section/nav…`): use `div`. `<!DOCTYPE html>` + utf-8 meta.

**Inline SVG / SVG `<use>` are not relied on.** Pieces are PNG data URIs (greyscale + alpha) made from the 12 SVGs in
`index.html`'s sprite (same art as the normal app).

**E-ink design rules** — no animation of any kind; no page scrolling (everything fits one screen, no scrollbars);
update only the DOM that changed (a move touches only the from/to squares, highlights and text), because every
repaint costs a visible flash; touch targets: in-game buttons ≥ 38 px (kept compact so the board gets the room — the board
takes every pixel of height left over, capped by the screen width), new-game panel ≥ 56 px (primary ≥ 64 px), promotion picker ≥ 56 px; text ≥ 16 px; pure
black/white UI with solid greys that are multiples of 17 (`#000 #111 … #aaa … #fff`, avoids dithering); highlight
with **borders/shapes**, not translucent colour; board: light squares `#fff`, dark squares `#aaa`, 2 px black board border.
Interaction is **tap-to-select then tap-to-move only** (no drag, no hover, no key shortcuts needed).

**Layout** — JS reads `window.innerWidth/innerHeight` (fallback `documentElement.clientWidth/Height`, then
`screen.width/height`) and sizes everything in integer px: portrait ≈ 600×800 → board 8×S with S = floor(width/8) capped
so the whole UI fits the height; landscape ≈ 800×600 → board on the left (S from the height), panel on the right.
The Kindle may not fire `resize`/`orientationchange` reliably: also poll every ~1.5 s and re-layout only on change.

**Robustness for a device we cannot test on**
- `kindle.html` shows JS errors ON SCREEN (inline `window.onerror` → visible `<pre>` with message, file:line and
  `navigator.userAgent`), and a watchdog (~5 s) that shows "game script did not start" + the UA if `kindle.js` never
  signalled `window.KindleChessLoaded = true`.
- `?kindle&debug` shows a diagnostics block: UA, `innerWidth×innerHeight`, `screen`, `devicePixelRatio`, and
  `typeof` for Worker / Int8Array / localStorage / Function.prototype.bind / Object.defineProperty, so the user can tell
  us what the browser really is.

## Files and owners
| File | Role | Owner |
|---|---|---|
| `kindle.html` | page: inline CSS, error/diagnostic hooks, `<script src="kindle.js?v=…">` | UI agent |
| `kindle.js` | **generated** ES5 bundle (`node tools/build-kindle.js`), committed, shipped | core agent builds, UI agent's files are inputs |
| `kindle/shim.js` | hand-written ES5 polyfills (everything in the "assume NOT available" list that the engine/AI/app need) | core agent |
| `tools/build-kindle.js` | dev tool: Babel-transpile `engine.js` + `ai.js` → ES5, concatenate, ES5 syntax gate, `--check` mode | core agent |
| `kindle/pieces.js` | generated: `window.KPIECES = {wK:'data:image/png;base64,…', …}` (12 greyscale PNG data URIs) via `tools/make-kindle-pieces.js` | UI agent |
| `kindle/app.js` | hand-written ES5 UI + controller, self-starting | UI agent |
| `test/kindle-*.js` | tests (never shipped) | both |

Bundle order inside `kindle.js` (one file ⇒ one request): `kindle/shim.js` → transpiled `engine.js` (defines global `Chess`)
→ transpiled `ai.js` core exposed as `KindleAI` → `kindle/pieces.js` → `kindle/app.js`.
`build-kindle.js` skips an input that doesn't exist yet (with a warning) so the two agents can work independently.
Each part is wrapped so it leaks no globals except `Chess`, `KindleAI`, `KPIECES`, `KindleChessLoaded`.

## KindleAI contract (core agent implements, UI agent consumes)
There is **no Worker** in Kindle mode: the search runs synchronously on the main thread.
```
KindleAI.think(req) -> { id, move, depth, score }
   req = { id, startFen, moves:[UCI…], level:1..20 }          // same fields as the normal worker protocol
   move = UCI string, or null only if the game is over. Never throws; always returns a legal move if one exists.
KindleAI.MAX_MS      // writable number, default 3000: wall-clock cap per think() on this slow device (levels whose own
                     // budget is smaller keep it). Keeps a single synchronous burst short enough not to trigger
                     // "script unresponsive" dialogs.
```
Memory: the transposition table must be small in Kindle mode (≤ ~1 MB equivalent, plain arrays — there are no typed arrays).
The normal `ai.js` behaviour must not change (tests: `node test/ai.test.js` 811/811, `node test/engine.test.js` 7644/0).

## Chess API reminder
`Chess.Game` etc. as documented in `ARCHITECTURE.md` (unchanged). The UI uses only that public API.

## UI contract (UI agent) — Kindle screen
Single screen, no scrolling. Contains: top/bottom player strips (name, captured pieces as small `img`s, material diff),
board (S×8 px) with coordinates, status line (also shows "Viewing 3. Bc4" + **Live** button while reviewing, "Computer is
thinking…" as static text), controls (New game, Flip, Undo, Resign [tap twice to confirm]), review (‹ ›) buttons + a short
move list window (last ~8 plies around the viewed ply, tappable labels), a **New game panel shown in-page** (not a modal):
mode (vs Computer / Two players), side (White / Black / Random), level with `−` / `+` buttons showing "Level 7 · Novice"
(tiers: 1–4 Beginner, 5–8 Novice, 9–12 Intermediate, 13–16 Advanced, 17–20 Expert), optional auto-flip for two players, Start.
Promotion: inline row of 4 piece buttons over the board. Game over: result text in the status area + Rematch / New game
buttons (no modal). Same rules as the normal app: bot moves first if the human plays Black, Undo in bot mode goes back to
the human's previous turn, review is read-only and a bot reply while reviewing is recorded without moving the board,
saved game + settings in `localStorage` (own key `chess.k1`; failure to save is silent), board orientation flips
without animation and pieces always stay upright.
