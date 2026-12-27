# Chess PWA — architecture & contracts

Static, zero-dependency, offline-first chess app. **Everything lives in `chess/`.** Do not touch files outside it
(the parent repo is an unrelated "flag-maker" project that has its own `index.html`, `js/`, `css/`).

## Hard constraints
- **Light.** No frameworks, no libraries, no web fonts, no CDN/analytics/network calls of any kind. Plain ES2017,
  classic scripts (no ES modules, so `importScripts` works in the worker). Soft size budget (raw, unminified):
  `index.html` ≤ 20 KB (incl. inline CSS + SVG pieces), `engine.js` ≤ 30 KB, `ai.js` ≤ 30 KB, `app.js` ≤ 30 KB.
  Write compact code; every byte is paid for by someone on a bad connection.
- **Cache everything.** A service worker precaches the whole app; after the first visit every reload is served from
  cache with zero network, and the app works fully offline.
- Must run from any static file server (`python3 -m http.server`). Workers/SW don't work on `file://`; that's fine.
- Standard chess only (no Chess960).

## Files and owners
| File | Role | Loaded by |
|---|---|---|
| `index.html` | shell, inline `<style>`, inline SVG piece sprite | browser |
| `engine.js` | rules engine (shared by UI and worker) | `<script defer>` and `importScripts` |
| `ai.js` | Web Worker: search + 20 difficulty levels | `new Worker('ai.js')`, created lazily on first bot game |
| `app.js` | UI + game controller | `<script defer>` |
| `sw.js`, `manifest.webmanifest`, `icon.svg`, PNG icons, `stamp.js`, `_headers`, `README.md` | PWA/caching/deploy | |
| `test/` | node tests (never precached/shipped) | |

## engine.js contract  (global `Chess`; also `module.exports = Chess` under node)

Squares are ints 0..63 in FEN reading order: **a8=0, b8=1 … h8=7, a7=8 … a1=56 … h1=63**.
(`file = sq & 7`, `rank = 8 - (sq >> 3)`.) Pieces are 2-char strings: colour `w|b` + type `P N B R Q K`
(`'wP'`, `'bK'`…); empty = `null`.

A **Move** is an opaque positive int (0 = "no move"), only meaningful for the position it was generated in.
Never inspect its bits outside engine.js; use helpers.

```
Chess.START_FEN
Chess.sqName(sq) -> 'e4'            Chess.sqIndex('e4') -> 36
Chess.moveFrom(m) -> sq             Chess.moveTo(m) -> sq
Chess.movePromo(m) -> '' | 'q'|'r'|'b'|'n'
Chess.moveToUci(m) -> 'e2e4' | 'e7e8q'

g = new Chess.Game(fen?)            // default START_FEN; throws Error on invalid FEN
g.turn                              // 'w' | 'b'
g.startFen                          // FEN this game began from
g.fen() -> string
g.pieceAt(sq) -> 'wP' | … | null
g.legalMoves() -> Move[]
g.legalMovesFrom(sq) -> Move[]
g.findMove(from, to, promo?) -> Move | 0   // promo 'q'|'r'|'b'|'n'; if the move is a promotion and promo is
                                           // omitted, queen is assumed; 0 if illegal
g.san(m) -> string                  // SAN of a legal move in the CURRENT position (call before playing); '+'/'#' suffixes
g.play(m) -> rec                    // plays a legal move (throws if illegal)
g.playUci('e2e4') -> rec | null     // null if unparsable/illegal
g.undo() -> rec | null              // takes back last move, returns its rec
g.history() -> rec[]                // all recs since startFen, oldest first
g.inCheck() -> boolean              // side to move is in check
g.kingSquare('w'|'b') -> sq
g.status() -> { over:boolean, result:'1-0'|'0-1'|'1/2-1/2'|'*',
                reason:'checkmate'|'stalemate'|'insufficient'|'fiftymove'|'repetition'|'' }
   // Draws are automatic: 3-fold repetition, 50-move rule (100 half-moves), insufficient material
   // (K v K, K+minor v K, K+B v K+B same-colour bishops). Cheap enough to call after every move.

rec = { move, uci, san, from, to, piece:'wP', captured:'bN'|null, capSq:sq|-1 /* where the captured piece stood —
        differs from `to` for en passant */, promo:''|'q'|'r'|'b'|'n', castle:''|'K'|'Q' /* king-/queen-side */,
        enPassant:boolean }
   // castling is a KING move (e1→g1 / e1→c1 …); the UI derives the rook hop from `castle` + `to`.
```

### Low-level API for the search (documented at the top of engine.js by its author)
The engine must also expose a fast, allocation-free path used by `ai.js` (typed arrays, incremental Zobrist hash as two
int32s, pseudo-legal generation into a preallocated buffer with a captures-only mode, make/unmake with legality check,
null-move make/unmake, `isAttacked`, direct read access to the board array for evaluation, repetition detection).
Target: `perft(5)` from the start position in ≲ 2 s under node on this machine; search should reach ≥ 1M nodes/s.

## ai.js contract  (classic Web Worker)

```
main → worker : { id:Number, startFen:String, moves:String[] /* UCI since startFen */, level:1..20 }
worker → main : { id, move:String|null /* UCI; null only if the game is over */, depth, score /* cp, side-to-move POV */ }
```
- The worker rebuilds the game (`new Chess.Game(startFen)` + `playUci`) per request so repetition/50-move history is correct.
- Must **always** answer with a legal move if one exists, within the level's time budget
  (level 20 ≤ ~2.5 s, level 1 ≲ 0.3 s on a desktop; budgets scale smoothly in between).
- The UI may `terminate()` the worker at any time to cancel (new game / undo); no cancel message is needed.
- Level 1 = clearly weak beginner (makes obvious blunders, ≈ 400 Elo feel); level 20 = strong expert
  (≈ 2000+ Elo feel for this engine); strength must increase **monotonically** with level.

## app.js / UI contract
- Modes: **vs Computer** (play White / Black / Random, level 1–20) and **Two players** (pass-and-play, same device).
- Level tiers shown in the UI: 1–4 Beginner, 5–8 Novice, 9–12 Intermediate, 13–16 Advanced, 17–20 Expert.
- **Flip board**: the board can be flipped at any time (button), in every mode. Pieces are *never* rotated or mirrored:
  they stay upright. Implement by re-mapping square→screen position (pieces are absolutely positioned and slide with a
  CSS `transform` transition), not by rotating the board container.
- Worker is created lazily the first time a bot game starts.
- Persist settings + the game in progress (startFen + UCI moves + orientation) in `localStorage` so a reload resumes instantly.
