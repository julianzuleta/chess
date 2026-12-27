/* chess/ai.js — chess bot (classic Web Worker): iterative-deepening PVS + 20 difficulty levels.
 * Worker protocol (ARCHITECTURE.md): {id,startFen,moves:[uci],level:1..20} -> {id,move:uci|null,depth,score}.
 * Also require()-able from node (module.exports = {makeAI, run, LV, C}) so tests / the ladder drive the same search. */
(function () {
'use strict';
const C = typeof importScripts === 'function' ? (importScripts('engine.js'), self.Chess) : require('./engine.js');
const MM = C.MAX_MOVES, S64 = C.S64, F_CAP = C.F_CAP, F_EP = C.F_EP;
const INF = 32000, MATE = 30000, MAXP = 96, MT = MATE - MAXP;

/* ===================== LEVEL TABLE (the only place that sets strength) =====================
 * d  max search depth (plies)       n  node cap      t  wall-clock cap, ms (safety net; the real limit only for L20)
 * q  max quiescence plies (0 = static eval at the horizon: the bot then misses recaptures and hangs pieces)
 * z  random noise per root move, +-cp (variety; at T>0 it is added to the scores before drawing)
 * T  softmax temperature, cp.  T>0 ("weak mode", L1-10): every root move is scored by a depth-d search and one is drawn
 *    with p ~ exp(score/T) (moves more than 5T below the best are excluded, a forced mate that was seen is always
 *    taken, queen promotions get +300 so they are not postponed).  T=0 (L11-20): normal alpha-beta, best move wins.
 * b  P(plays a uniformly random legal move)     m  P(notices a mate in 1) when T>0 (deeper levels always see it)
 * Device independence: L1-10 are limited by depth only, L11-19 by node counts (the t column only protects slow
 * devices), L20 by time.  Calibrated by self-play ladders (test/ai-ladder.js, node-count budgets, 300 games per
 * adjacent pair for L1-14, 40-100 above): each level beats the previous one 69-83 %, mean step ~200 self-play Elo.
 * Strength per level, self-play Elo (L1 = 0) / rough human-scale estimate (assumes L1 ~ 400, L20 ~ 2200 - an
 * assumption, not a measurement; there is no external anchor):
 *    1:0/400   2:210/500   3:450/610   4:700/730   5:870/810   6:1100/920   7:1350/1030  8:1560/1130  9:1750/1220 10:1930/1300
 *   11:2140/1400 12:2360/1500 13:2620/1630 14:2810/1720 15:2980/1800 16:3230/1910 17:3380/1980 18:3550/2070 19:3690/2130 20:3840/2200 */
const LV = [
//  d     n      t     q   z    T    b    m
  [2, 1e9, 1500,  0, 20, 110, .10, .35], //  1  beginner: 2-ply, no quiescence, very loose choice, 10% random moves
  [2, 1e9, 1500,  0, 16,  74, .05, .55], //  2
  [2, 1e9, 1500,  0, 12,  44, .01, .80], //  3
  [2, 1e9, 1500,  1, 16,  80,   0, .90], //  4
  [2, 1e9, 1500, 99, 14,  75,   0,   1], //  5  novice: sees all 2-ply tactics, still picks loosely
  [2, 1e9, 1500, 99, 11,  49,   0,   1], //  6
  [3, 1e9, 1500, 99, 11,  57,   0,   1], //  7
  [3, 1e9, 1500, 99, 10,  43,   0,   1], //  8
  [4, 1e9, 1500, 99,  9,  44,   0,   1], //  9  intermediate
  [4, 1e9, 1500, 99, 10,  30,   0,   1], // 10
  [30, 2e3, 1500, 99, 10,  0,   0,   1], // 11  from here: alpha-beta with a node cap
  [30, 4e3, 1500, 99,  8,  0,   0,   1], // 12
  [30, 95e2, 1500, 99,  8,  0,   0,   1], // 13  advanced
  [30, 17e3, 1800, 99,  8,  0,   0,   1], // 14
  [30, 3e4,  700, 99,  6,  0,   0,   1], // 15
  [30, 75e3,  900, 99,  6,  0,   0,   1], // 16
  [30, 14e4, 1200, 99,  5,  0,   0,   1], // 17  expert
  [30, 34e4, 1600, 99,  5,  0,   0,   1], // 18
  [30, 85e4, 2000, 99,  4,  0,   0,   1], // 19
  [30, 1e9, 2400, 99,  4,  0,   0,   1]  // 20  full strength: time-limited only (~2.4 s + wake-up slack < 2.5 s)
];

/* ===================== evaluation: PeSTO tables + light pawn / king / rook terms ===================== */
// piece-square tables, white's view (index 0 = a8 = Chess sq64): P mg,eg  N mg,eg  B mg,eg  R mg,eg  Q mg,eg  K mg,eg
const PT = [
[0,0,0,0,0,0,0,0,98,134,61,95,68,126,34,-11,-6,7,26,31,65,56,25,-20,-14,13,6,21,23,12,17,-23,-27,-2,-5,12,17,6,10,-25,-26,-4,-4,-10,3,3,33,-12,-35,-1,-20,-23,-15,24,38,-22,0,0,0,0,0,0,0,0],
[0,0,0,0,0,0,0,0,178,173,158,134,147,132,165,187,94,100,85,67,56,53,82,84,32,24,13,5,-2,4,17,17,13,9,-3,-7,-7,-8,3,-1,4,7,-6,1,0,-5,-1,-8,13,8,8,10,13,0,2,-7,0,0,0,0,0,0,0,0],
[-167,-89,-34,-49,61,-97,-15,-107,-73,-41,72,36,23,62,7,-17,-47,60,37,65,84,129,73,44,-9,17,19,53,37,69,18,22,-13,4,16,13,28,19,21,-8,-23,-9,12,10,19,17,25,-16,-29,-53,-12,-3,-1,18,-14,-19,-105,-21,-58,-33,-17,-28,-19,-23],
[-58,-38,-13,-28,-31,-27,-63,-99,-25,-8,-25,-2,-9,-25,-24,-52,-24,-20,10,9,-1,-9,-19,-41,-17,3,22,22,22,11,8,-18,-18,-6,16,25,16,17,4,-18,-23,-3,-1,15,10,-3,-20,-22,-42,-20,-10,-6,-2,-20,-23,-44,-29,-51,-23,-15,-22,-18,-50,-64],
[-29,4,-82,-37,-25,-42,7,-8,-26,16,-18,-13,30,59,18,-47,-16,37,43,40,35,50,37,-2,-4,5,19,50,37,37,7,-2,-6,13,13,26,34,12,10,4,0,15,15,15,14,27,18,10,4,15,16,0,7,21,33,1,-33,-3,-14,-21,-13,-12,-39,-21],
[-14,-21,-11,-8,-7,-9,-17,-24,-8,-4,7,-12,-3,-13,-4,-14,2,-8,0,-1,-2,6,0,4,-3,9,12,9,14,10,3,2,-6,3,13,19,7,10,-3,-9,-12,-3,8,10,13,3,-7,-15,-14,-18,-7,-1,4,-9,-15,-27,-23,-9,-23,-5,-9,-16,-5,-17],
[32,42,32,51,63,9,31,43,27,32,58,62,80,67,26,44,-5,19,26,36,17,45,61,16,-24,-11,7,26,24,35,-8,-20,-36,-26,-12,-1,9,-7,6,-23,-45,-25,-16,-17,3,0,-5,-33,-44,-16,-20,-9,-1,11,-6,-71,-19,-13,1,17,16,7,-37,-26],
[13,10,18,15,12,12,8,5,11,13,13,11,-3,3,8,3,7,7,7,5,4,-3,-5,-3,4,3,13,1,2,1,-1,2,3,5,8,4,-5,-6,-8,-11,-4,0,-5,-1,-7,-12,-8,-16,-6,-6,0,2,-9,-9,-11,-3,-9,2,3,-1,-5,-13,4,-20],
[-28,0,29,12,59,44,43,45,-24,-39,-5,1,-16,57,28,54,-13,-17,7,8,29,56,47,57,-27,-27,-16,-16,-1,17,-2,1,-9,-26,-9,-10,-2,-4,3,-3,-14,2,-11,-2,-5,2,14,5,-35,-8,11,2,8,15,-3,1,-1,-18,-9,10,-15,-25,-31,-50],
[-9,22,22,27,27,19,10,20,-17,20,32,41,58,25,30,0,-20,6,9,49,47,35,19,9,3,22,24,45,57,40,57,36,-18,28,19,47,31,34,39,23,-16,-27,15,6,9,17,10,5,-22,-23,-30,-16,-16,-23,-36,-32,-33,-28,-22,-43,-5,-32,-20,-41],
[-65,23,16,-15,-56,-34,2,13,29,-1,-20,-7,-8,-4,-38,-29,-9,24,2,-16,-20,6,22,-22,-17,-20,-12,-27,-30,-25,-14,-36,-49,-1,-27,-39,-46,-44,-33,-51,-14,-14,-22,-46,-44,-30,-15,-27,1,7,-8,-64,-43,-16,9,8,-15,36,12,-54,8,-28,24,14],
[-74,-35,-18,-18,-11,15,4,-17,-12,17,14,17,17,38,23,11,10,17,23,15,20,45,44,13,-8,22,24,27,26,33,26,3,-18,-4,21,24,27,23,9,-11,-19,-3,11,21,23,16,7,-9,-27,-11,4,13,14,4,-5,-17,-53,-34,-21,-11,-28,-14,-24,-43]
];
const MV = [0, 82, 337, 365, 477, 1025, 0], EV = [0, 94, 281, 297, 512, 936, 0], PH = [0, 0, 1, 1, 2, 4, 0];
const VV = [0, 1, 3, 3, 5, 9, 10], VP = [0, 100, 320, 330, 500, 950, 0]; // ordering values / delta-pruning values
const PM = [0, 3, 8, 16, 30, 50], PE = [0, 8, 18, 38, 70, 110];       // passed pawn bonus by advancement (rows from start)
const MG = new Int16Array(1024), EG = new Int16Array(1024);          // [piece << 6 | sq64], white POV, black negated
for (let t = 1; t < 7; t++) for (let s = 0; s < 64; s++) {
  const k = s ^ 56, a = PT[t * 2 - 2], e = PT[t * 2 - 1];
  MG[t << 6 | s] = MV[t] + a[s]; EG[t << 6 | s] = EV[t] + e[s];
  MG[(t | 8) << 6 | s] = -(MV[t] + a[k]); EG[(t | 8) << 6 | s] = -(EV[t] + e[k]);
}
const LR = new Int8Array(4096); // late-move-reduction table [depth << 6 | moveNumber]
for (let d = 1; d < 64; d++) for (let c = 1; c < 64; c++) LR[d << 6 | c] = Math.max(0, (0.6 + Math.log(d) * Math.log(c) / 2.4) | 0);

function makeAI() {
  let g, b, rng = Math.random, nodes = 0, nMax = 0, tEnd = 0, stop = false, free = false, qMax = 99, age = 0;
  let tk, tm, td, tmk = 0, tb = 0; // transposition table: check word / move / (score16 | depth8 << 16 | flag2 << 24 | age6 << 26)
  const mbuf = new Int32Array(MM * (MAXP + 2)), sbuf = new Int32Array(MM * (MAXP + 2));
  const hist = new Int32Array(32768), kil = new Int32Array(MAXP * 2 + 4), ql = new Int32Array(MAXP * 48);
  const wc = new Int8Array(10), bc = new Int8Array(10), wa = new Int8Array(10), wb = new Int8Array(10);
  const ba = new Int8Array(10), bb = new Int8Array(10), cnt = new Int8Array(16), rkv = new Int8Array(24), NPM = new Int32Array(2);

  const cm = s => { const r = s >> 4, f = s & 7; return (r < 4 ? 3 - r : r - 4) + (f < 4 ? 3 - f : f - 4); };

  // Static evaluation, side-to-move POV. Tapered mg/eg; mirror-symmetric by construction.
  function evaluate() {
    let mg = 0, eg = 0, ph = 0, nr = 0, bm = 0;
    for (let c = 0; c < 10; c++) { wc[c] = bc[c] = 0; wa[c] = bb[c] = 8; wb[c] = ba[c] = -1; }
    cnt.fill(0);
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const p = b[r << 4 | f];
      if (p === 0) continue;
      const t = p & 7, i = p << 6 | r << 3 | f;
      mg += MG[i]; eg += EG[i]; ph += PH[t]; cnt[p]++;
      if (t === 1) {
        const c = f + 1;
        if (p === 1) { wc[c]++; if (wa[c] === 8) wa[c] = r; wb[c] = r; }
        else { bc[c]++; if (bb[c] === 8) bb[c] = r; ba[c] = r; }
      } else if (t === 4) rkv[nr++] = (p >> 3) << 4 | (f + 1);
      else if (t === 3) bm |= 1 << ((r + f) & 1);
    }
    NPM[0] = cnt[2] + cnt[3] + cnt[4] + cnt[5]; NPM[1] = cnt[10] + cnt[11] + cnt[12] + cnt[13];
    if (!cnt[1] && !cnt[9] && !cnt[4] && !cnt[5] && !cnt[12] && !cnt[13] &&
        (NPM[0] + NPM[1] <= 1 || (!cnt[2] && !cnt[10] && bm !== 3))) return 0; // dead material (same rule as the engine)
    if (cnt[3] > 1) { mg += 30; eg += 45; }
    if (cnt[11] > 1) { mg -= 30; eg -= 45; }
    for (let c = 1; c < 9; c++) {
      const w = wc[c], k = bc[c];
      if (w) {
        if (w > 1) { mg -= 8 * (w - 1); eg -= 16 * (w - 1); }
        if (!wc[c - 1] && !wc[c + 1]) { mg -= 10 * w; eg -= 14 * w; }
        const r = wa[c];
        if (bb[c - 1] >= r && bb[c] >= r && bb[c + 1] >= r) { mg += PM[6 - r]; eg += PE[6 - r]; }
      }
      if (k) {
        if (k > 1) { mg += 8 * (k - 1); eg += 16 * (k - 1); }
        if (!bc[c - 1] && !bc[c + 1]) { mg += 10 * k; eg += 14 * k; }
        const r = ba[c];
        if (wb[c - 1] <= r && wb[c] <= r && wb[c + 1] <= r) { mg -= PM[r - 1]; eg -= PE[r - 1]; }
      }
    }
    for (let i = 0; i < nr; i++) { // rooks on open / half-open files
      const v = rkv[i], c = v & 15, bl = v >> 4;
      if (!(bl ? bc : wc)[c]) { const x = (bl ? wc : bc)[c] ? 10 : 22; if (bl) { mg -= x; eg -= x >> 1; } else { mg += x; eg += x >> 1; } }
    }
    for (let col = 0; col < 2; col++) { // pawn shield in front of a castled-ish king (middlegame only)
      const ks = g.ksq[col], kr = ks >> 4, kf = ks & 7;
      if (col ? kr < 2 : kr > 5) {
        let sh = 0;
        for (let c = Math.max(1, kf), e = Math.min(8, kf + 2); c <= e; c++) {
          const d = col ? bb[c] - kr : kr - wb[c];
          sh += d === 1 ? 2 : d === 2 ? 1 : -2;
        }
        mg += col ? -sh * 8 : sh * 8;
      }
    }
    const mat = (cnt[1] - cnt[9]) * 100 + (cnt[2] - cnt[10]) * 320 + (cnt[3] - cnt[11]) * 330 + (cnt[4] - cnt[12]) * 500 + (cnt[5] - cnt[13]) * 950;
    if (ph <= 10 && (mat > 280 || mat < -280)) { // mop-up: drive the bare king to the edge, bring ours close
      const w = mat > 0 ? 0 : 1, l = w ^ 1;
      if (NPM[l] === 0 && NPM[w] > 0) {
        const x = g.ksq[w], y = g.ksq[l], r = y >> 4, f = y & 7;
        // B+N v K: the mate happens in a corner of the bishop's colour; otherwise any edge/corner will do
        const e = NPM[w] === 2 && cnt[w ? 11 : 3] && cnt[w ? 10 : 2] ? 24 * (14 - (bm & 1 ? Math.min(r + f, 14 - r - f) : Math.min(r + 7 - f, 7 - r + f))) : 10 * cm(y);
        const v = e + 4 * (14 - Math.abs((x >> 4) - r) - Math.abs((x & 7) - f));
        eg += w ? -v : v;
      }
    }
    if (ph > 24) ph = 24;
    const s = ((mg * ph + eg * (24 - ph)) / 24) | 0;
    return (g.stm ? -s : s) + 8;
  }

  function alloc(bits) {
    if (tk && bits <= tb) return;
    tb = bits; const n = 1 << bits;
    tk = new Int32Array(n); tm = new Int32Array(n); td = new Int32Array(n); tmk = n - 1;
  }

  function hup(i, bo) { hist[i] += bo - ((hist[i] * (bo < 0 ? -bo : bo) / 16384) | 0); }

  // move-ordering scores into sbuf[o..n)
  function sm(o, n, ttm, k1, k2, hb) {
    for (let i = o; i < n; i++) {
      const m = mbuf[i], pr = (m >> 14) & 7;
      let s;
      if (m === ttm) s = 1e9;
      else if (pr) s = pr === 5 ? 1e7 + 900 + (m & F_CAP ? VV[b[(m >> 7) & 127] & 7] * 100 : 0) : -2e6;
      else if (m & F_CAP) s = 1e7 + 100 * VV[m & F_EP ? 1 : b[(m >> 7) & 127] & 7] - VV[b[m & 127] & 7];
      else s = m === k1 ? 6e6 : m === k2 ? 5.9e6 : hist[hb | (m & 16383)];
      sbuf[i] = s;
    }
  }

  // selection step: bring the best-scored remaining move to slot i
  function pick(i, n) {
    let j = i, bs = sbuf[i];
    for (let k = i + 1; k < n; k++) if (sbuf[k] > bs) { bs = sbuf[k]; j = k; }
    const m = mbuf[j]; mbuf[j] = mbuf[i]; sbuf[j] = sbuf[i]; mbuf[i] = m; sbuf[i] = bs;
    return m;
  }

  function tick() { if (++nodes > nMax || (!(nodes & 1023) && Date.now() > tEnd)) { if (!free) stop = true; } }

  // quiescence: captures + queen promotions; full evasion search when in check
  function qs(a, bt, ply, qd) {
    tick();
    if (stop) return 0;
    const inChk = g.inCheck();
    let best = -INF, sp = 0;
    if (!inChk) {
      sp = best = evaluate();
      if (sp >= bt || qd >= qMax || ply >= MAXP) return sp;
      if (sp > a) a = sp;
    } else if (qd > 12 || ply >= MAXP) return evaluate();
    const o = ply * MM, n = g.gen(mbuf, o, !inChk);
    sm(o, n, 0, 0, 0, g.stm << 14);
    let mc = 0;
    for (let i = o; i < n; i++) {
      const m = pick(i, n), cap = m & F_CAP, to = (m >> 7) & 127;
      let vic = 0;
      if (!inChk) {
        vic = m & F_EP ? 1 : b[to] & 7;
        if (sp + VP[vic] + ((m >> 14) & 7 ? 800 : 200) <= a) continue; // delta pruning
      }
      if (!g.make(m)) continue;
      mc++;
      if (!inChk && cap && !((m >> 14) & 7) && VV[vic] < VV[b[to] & 7] && g.isAttacked(to, g.stm)) { g.unmake(); continue; } // losing capture
      const v = -qs(-bt, -a, ply + 1, qd + 1);
      g.unmake();
      if (stop) return 0;
      if (v > best) { best = v; if (v > a) { a = v; if (v >= bt) break; } }
    }
    return inChk && !mc ? ply - MATE : best;
  }

  function search(d, a, bt, ply, nul) {
    const pv = bt - a > 1, inChk = g.inCheck();
    if (g.hm >= 100) return inChk && !g.hasLegalMove() ? ply - MATE : 0;
    if (g.repCount() > 0) return 0;
    if (ply >= MAXP - 1) return evaluate();
    if (inChk) d++;
    if (d <= 0) return qs(a, bt, ply, 0);
    tick();
    if (stop) return 0;
    if (a < ply - MATE) a = ply - MATE;               // mate-distance pruning
    if (bt > MATE - ply - 1) bt = MATE - ply - 1;
    if (a >= bt) return a;
    const hi = g.hHi, ix = g.hLo & tmk;
    let ttm = 0;
    if (tk[ix] === hi) {
      const e = td[ix]; ttm = tm[ix];
      if (!pv && ((e >>> 16) & 255) >= d) {
        let v = (e & 0xFFFF) - 32768; const fl = (e >>> 24) & 3;
        if (v > MT) v -= ply; else if (v < -MT) v += ply;
        if (fl === 0 || (fl === 1 ? v >= bt : v <= a)) return v;
      }
    }
    let ev = 0;
    if (!inChk && !pv) {
      ev = evaluate();
      if (d <= 5 && ev - 90 * d >= bt) return ev;      // reverse futility
      if (nul && d >= 3 && ev >= bt && NPM[g.stm] > 0) { // null move
        g.makeNull();
        const v = -search(d - 3 - (d >= 6) - (ev - bt > 200), -bt, 1 - bt, ply + 1, false);
        g.unmake();
        if (stop) return 0;
        if (v >= bt) return v > MT ? bt : v;
      }
    }
    const o = ply * MM, n = g.gen(mbuf, o, false), hb = g.stm << 14, k1 = kil[ply * 2], k2 = kil[ply * 2 + 1], a0 = a, qo = ply * 48;
    sm(o, n, ttm, k1, k2, hb);
    let best = -INF, bm = 0, mc = 0, qn = 0;
    for (let i = o; i < n; i++) {
      const m = pick(i, n);
      if (!g.make(m)) continue;
      mc++;
      const quiet = !(m & F_CAP) && !((m >> 14) & 7), gv = g.inCheck();
      if (quiet && !pv && !inChk && !gv && mc > 1 && ((d <= 3 && ev + 100 + 90 * d <= a) || (d <= 4 && mc > 5 + d * d))) { g.unmake(); continue; }
      const nd = d - 1;
      let v;
      if (mc === 1) v = -search(nd, -bt, -a, ply + 1, true);
      else {
        let r = 0;
        if (d >= 3 && mc > 3 && quiet && !inChk && !gv) {
          r = LR[(d < 63 ? d : 63) << 6 | (mc < 63 ? mc : 63)] + (pv ? 0 : 1) - (m === k1 || m === k2 ? 1 : 0);
          if (r > nd - 1) r = nd - 1;
          if (r < 0) r = 0;
        }
        v = -search(nd - r, -a - 1, -a, ply + 1, true);
        if (v > a && r > 0) v = -search(nd, -a - 1, -a, ply + 1, true);
        if (v > a && v < bt) v = -search(nd, -bt, -a, ply + 1, true);
      }
      g.unmake();
      if (stop) return 0;
      if (quiet && qn < 47) ql[qo + qn++] = m;
      if (v > best) {
        best = v; bm = m;
        if (v > a) {
          a = v;
          if (v >= bt) {
            if (quiet) {
              if (k1 !== m) { kil[ply * 2 + 1] = k1; kil[ply * 2] = m; }
              const bo = d * d > 300 ? 300 : d * d;
              hup(hb | (m & 16383), bo);
              for (let j = 0; j < qn - 1; j++) hup(hb | (ql[qo + j] & 16383), -bo);
            }
            break;
          }
        }
      }
    }
    if (!mc) return inChk ? ply - MATE : 0;
    const e = td[ix];
    if (tk[ix] === hi || (e >>> 26) !== age || d >= ((e >>> 16) & 255) - 1) {
      let v = best;
      if (v > MT) v += ply; else if (v < -MT) v -= ply;
      if (!bm && tk[ix] === hi) bm = tm[ix];
      tk[ix] = hi; tm[ix] = bm;
      td[ix] = (v + 32768) | (d > 255 ? 255 : d) << 16 | (best >= bt ? 1 : best > a0 ? 0 : 2) << 24 | age << 26;
    }
    return best;
  }

  // Pick a move: returns {move (int, 0 = none), uci, depth, score (cp, stm POV), nodes}
  function think(game, level, opt) {
    opt = opt || {};
    g = game; b = g.b; rng = opt.rng || Math.random;
    const L = opt.L || LV[Math.min(20, Math.max(1, level | 0 || 1)) - 1]; // opt.L: parameter row override (calibration harness)
    const maxD = opt.depth || L[0], maxN = opt.nodes || L[1] * (opt.nodeScale || 1), maxT = opt.time || L[2] * (opt.timeScale || 1);
    const qm = L[3], noise = L[4], T = L[5], blun = L[6], pm = L[7];
    alloc(Math.min(opt.ttBits || 20, Math.max(14, Math.min(20, Math.ceil(Math.log2(Math.min(maxN, maxT * 1500, Math.pow(4, maxD + 3))))))));  // opt.ttBits: TT size cap (Kindle build)
    age = (age + 1) & 63; hist.fill(0); kil.fill(0);
    nodes = 0; stop = false; free = true; nMax = maxN; qMax = qm;
    const t0 = Date.now(); tEnd = t0 + maxT;
    const softEnd = t0 + maxT * 0.55;
    const n0 = g.gen(mbuf, 0, false), rm = [];
    for (let i = 0; i < n0; i++) { const m = mbuf[i]; if (g.make(m)) { g.unmake(); rm.push(m); } }
    const out = (m, d, s) => ({ move: m, uci: m ? C.moveToUci(m) : null, depth: d, score: s, nodes });
    if (!rm.length) return out(0, 0, g.inCheck() ? -MATE : 0);
    if (rm.length === 1) return out(rm[0], 0, evaluate());
    for (let i = rm.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0, t = rm[i]; rm[i] = rm[j]; rm[j] = t; } // random tie-breaks
    if (blun && rng() < blun) return out(rm[(rng() * rm.length) | 0], 0, 0);
    const mv = m => (m & F_CAP ? 1 + VV[m & F_EP ? 1 : b[(m >> 7) & 127] & 7] * 10 - VV[b[m & 127] & 7] : 0) + (((m >> 14) & 7) === 5 ? 90 : 0);
    rm.sort((x, y) => mv(y) - mv(x));
    const nr = rm.length;

    if (T > 0) { // ---- weak levels: score every root move shallowly, then draw one at random ----
      const M = T * 5;
      let fin = null, done = 0;
      for (let d = 1; d <= maxD; d++) {
        if (d > 1 && (Date.now() > softEnd || nodes >= maxN)) break;
        free = d === 1;
        const sc = new Array(nr).fill(-INF);
        let bf = -INF;
        for (let i = 0; i < nr; i++) {
          g.make(rm[i]);
          const al = bf === -INF ? -INF : bf - M;
          let v;
          if (pm < 1 && g.inCheck() && !g.hasLegalMove()) v = rng() < pm ? MATE : -evaluate(); // mate in 1: seen with prob m
          else v = -search(d - 1, -INF, -al, 1, true);
          g.unmake();
          if (stop) break;
          if (v > al) { sc[i] = v; if (v > bf) bf = v; }
        }
        if (stop) break;
        fin = sc; done = d;
      }
      let mx = -INF, bi = 0; const x = [];
      for (let i = 0; i < nr; i++) if (fin[i] > -INF) {
        x[i] = fin[i] + noise * (2 * rng() - 1) + (((rm[i] >> 14) & 7) === 5 ? 300 : 0); // promotions are attractive
        if (x[i] > mx) mx = x[i];
        if (fin[i] > fin[bi]) bi = i;
      }
      if (fin[bi] > MT) return out(rm[bi], done, fin[bi]); // a forced mate was seen: take the shortest one
      let tot = 0; const w = [];
      for (let i = 0; i < nr; i++) tot += w[i] = x[i] === undefined ? 0 : Math.exp((x[i] - mx) / T);
      let r = rng() * tot, pick = 0;
      for (let i = 0; i < nr; i++) { if ((r -= w[i]) < 0) { pick = i; break; } pick = i; }
      return out(rm[pick], done, fin[pick]);
    }

    // ---- strong levels: PVS with aspiration windows, small per-move noise for variety ----
    const nz = rm.map(() => Math.round((rng() * 2 - 1) * noise));
    const front = i => { const m = rm[i], z = nz[i]; rm.splice(i, 1); nz.splice(i, 1); rm.unshift(m); nz.unshift(z); };
    let bestM = rm[0], bestS = 0, done = 0, prev = 0;
    for (let d = 1; d <= maxD; d++) {
      if (d > 1 && (Date.now() > softEnd || nodes >= maxN)) break;
      free = d === 1;
      let a = -INF, bt = INF, w = 30, cm = 0, cs = 0, ib = 0, is = 0;
      if (d >= 6) { a = prev - w; bt = prev + w; }
      for (;;) {
        let al = a, bs = -INF; ib = 0;
        for (let i = 0; i < nr; i++) {
          const m = rm[i], z = nz[i];
          g.make(m);
          let v;
          if (i === 0) v = -search(d - 1, z - bt, z - al, 1, true) + z;
          else {
            v = -search(d - 1, z - al - 1, z - al, 1, true) + z;
            if (v > al && v < bt) v = -search(d - 1, z - bt, z - al, 1, true) + z;
          }
          g.unmake();
          if (stop) break;
          if (v > bs) { bs = v; if (v > al) { al = v; ib = i; is = v; cm = m; cs = v - z; if (v >= bt) break; } }
        }
        if (stop) break;
        if (bs <= a && a > -INF) { a = Math.max(-INF, a - w * 3); w *= 3; continue; }
        if (bs >= bt && bt < INF) { front(ib); bt = Math.min(INF, bt + w * 3); w *= 3; continue; }
        break;
      }
      if (stop) { if (cm) { bestM = cm; bestS = cs; } break; } // aborted: a fully searched improvement is still trustworthy
      bestM = rm[ib]; bestS = is - nz[ib]; prev = is; done = d;
      front(ib);
      if ((bestS > MT || bestS < -MT) && MATE - Math.abs(bestS) <= d + 1) break; // forced mate found
    }
    return out(bestM, done, bestS);
  }

  function reset() { if (tk) { tk.fill(0); tm.fill(0); td.fill(0); } }
  return { think, evaluate: game => { g = game; b = g.b; return evaluate(); }, reset, tt: () => ({ tk, tm, td }) };
}

// Worker entry: rebuild the game from startFen + UCI moves (so repetition / 50-move history is right), then think.
let ai;
function run(m) {
  const res = { id: m.id, move: null, depth: 0, score: 0 };
  try {
    const g = new C.Game(m.startFen || undefined);
    for (const u of m.moves || []) if (!g.playUci(u)) break;
    ai = ai || makeAI();
    let r;
    try { r = ai.think(g, m.level); } catch (e) { const l = g.legalMoves(); r = { move: l[0] || 0, uci: l[0] ? C.moveToUci(l[0]) : null, depth: 0, score: 0 }; }
    res.move = r.uci; res.depth = r.depth; res.score = r.score;
  } catch (e) { /* invalid FEN: null move */ }
  return res;
}
if (typeof importScripts === 'function') self.onmessage = e => postMessage(run(e.data || {}));
if (typeof module === 'object' && module.exports) module.exports = { makeAI, run, LV, C };
})();
