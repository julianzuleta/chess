/* kindle/ai-glue.js - hand-written ES5. Spliced by tools/build-kindle.js right after the transpiled ai.js, inside the
 * function that defines KindleAI. In scope there: `Chess` (the engine), `polyfilled` (names the shim installed) and
 * `module.exports` = { makeAI, run, LV, C } exactly as ai.js exports it under node. The part must evaluate to the
 * KindleAI object, so the build wraps it as `var KindleAI = (function (Chess, polyfilled) { ... ; <this file> }(...))`.
 *
 * KindleAI.think(req) -> { id, move, depth, score, nodes, ms }     (nodes/ms: diagnostics)
 *   req = { id, startFen, moves:[UCI...], level:1..20 }   (same fields as the Worker protocol of ai.js)
 *   Synchronous (no Worker on the Kindle). Never throws. move = UCI string, or null only when there is no legal move
 *   (or the request is unusable). Always a legal move if one exists.
 * KindleAI.MAX_MS  wall-clock cap per think() in ms (writable, default 3000, bad values -> 3000, above 60000 -> 60000). A level whose own budget (LV[level-1][2])
 *                  is smaller keeps it. The search checks the clock every 1024 nodes, so a call overruns by at most
 *                  1024 nodes' worth of time plus the (never time-limited) 1-ply pass.
 * KindleAI.LEVEL_CAPS  true (default, as in the contract): a level whose own time budget (ai.js LV table, 0.7 .. 2.4 s) is smaller
 *                  than MAX_MS keeps it. false: every level may use MAX_MS (on a CPU 30x slower than a desktop the per-level
 *                  budgets of levels 15-19 bind before their node caps do, which flattens the top of the ladder).
 * KindleAI.TT_BITS log2 of the transposition-table entries (writable, default 15: 3 arrays x 32768 plain-array slots).
 * KindleAI.polyfilled  list of the builtins the shim had to install (diagnostics).
 * KindleAI.internals   { makeAI, LV, Chess } for tests / tooling.
 */
var A = module.exports, ai = null, DEF_MS = 3000;

function buildGame(req) {
  var g = new Chess.Game(req.startFen || undefined), mv = req.moves, i;
  if (mv && typeof mv.length === 'number') for (i = 0; i < mv.length; i++) if (!g.playUci(mv[i])) break;
  return g;
}

var api = {
  MAX_MS: DEF_MS,
  LEVEL_CAPS: true,
  TT_BITS: 15,
  polyfilled: polyfilled,
  internals: { makeAI: A.makeAI, LV: A.LV, Chess: Chess },
  think: function (req) {
    var t0 = Date.now(), res = { id: null, move: null, depth: 0, score: 0, nodes: 0, ms: 0 }, g = null, r, level, ms, own;
    try {
      req = req || {};
      res.id = req.id === undefined ? null : req.id;
      g = buildGame(req);
      level = Math.min(20, Math.max(1, (req.level | 0) || 1));
      ms = +api.MAX_MS;
      if (!(ms >= 1)) ms = DEF_MS;                   // NaN / 0 / negative / undefined -> default
      if (ms > 60000) ms = 60000;                    // no runaway searches (Infinity / 1e9 with LEVEL_CAPS=false)
      own = api.LEVEL_CAPS === false ? ms : A.LV[level - 1][2];
      if (!ai) ai = A.makeAI();
      r = ai.think(g, level, { time: own < ms ? own : ms, ttBits: api.TT_BITS >= 8 && api.TT_BITS <= 20 ? api.TT_BITS | 0 : 15 });
      res.move = r.uci; res.depth = r.depth; res.score = r.score; res.nodes = r.nodes;
    } catch (e) {
      ai = null;                                      // drop possibly inconsistent search state
      try {                                           // fall back to any legal move of a freshly rebuilt position
        g = buildGame(req || {});
        r = g.legalMoves();
        res.move = r.length ? Chess.moveToUci(r[0]) : null;
        res.depth = 0; res.score = 0;
      } catch (e2) { res.move = null; }
    }
    res.ms = Date.now() - t0;
    return res;
  }
};
return api;
