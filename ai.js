/* chess/ai.js — chess bot (classic Web Worker): iterative-deepening PVS + 20 difficulty levels.
 * Worker protocol (ARCHITECTURE.md): {id,startFen,moves:[uci],level:1..20} -> {id,move:uci|null,depth,score}.
 * Also require()-able from node (module.exports = {makeAI, run, LV, C}) so tests / the ladder drive the same search. */
(function () {
'use strict';
const C = typeof importScripts === 'function' ? (importScripts('engine.js'), self.Chess) : require('./engine.js');
const MM = C.MAX_MOVES, S64 = C.S64, ZL = C.ZL, ZH = C.ZH, DS = C.DS, F_CAP = C.F_CAP, F_EP = C.F_EP, F_CASTLE = C.F_CASTLE;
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

/* ===================== evaluation: tuned PeSTO tables + light pawn / king / rook terms =====================
 * Weights below were fitted (Texel method: logistic loss on game results of ~24k self-play games, ~1.8M quiet positions; held-out games for validation). */
// piece-square tables, white's view (index 0 = a8 = Chess sq64): P mg,eg  N mg,eg  B mg,eg  R mg,eg  Q mg,eg  K mg,eg
const PT = [
[0,0,0,0,0,0,0,0,89,124,55,87,69,123,25,-13,-11,9,13,30,59,45,15,0,-11,5,9,33,28,16,7,-25,-16,-6,7,13,14,10,-12,-30,-23,-4,-5,-18,-5,-13,32,-15,-36,-21,-11,-40,-32,15,16,-29,0,0,0,0,0,0,0,0],
[0,0,0,0,0,0,0,0,135,135,134,102,134,121,150,154,80,78,74,39,34,48,62,69,56,30,17,3,0,6,20,25,34,28,9,3,-4,4,23,23,26,15,15,11,16,13,12,16,50,28,25,25,22,15,15,13,0,0,0,0,0,0,0,0],
[-171,-90,-35,-50,63,-98,-14,-108,-62,-37,66,41,19,63,4,-14,-42,56,33,71,92,128,58,43,-2,7,32,56,42,63,23,39,-5,1,6,15,27,22,23,-1,-27,1,10,14,3,23,31,-14,-30,-52,-11,4,5,35,-11,-14,-104,-22,-57,-28,-14,-27,-15,-34],
[-63,-40,-11,-27,-28,-25,-61,-96,-23,-8,-25,3,-14,-23,-25,-51,-19,-14,11,16,-2,-10,-21,-40,-14,6,19,23,18,-2,16,-15,-10,-5,24,24,31,16,-1,-21,-16,-5,12,15,16,0,-12,-27,-40,-20,-15,-11,3,-23,-21,-45,-29,-64,-25,-12,-20,-20,-50,-69],
[-28,6,-82,-38,-24,-42,7,-5,-29,18,-14,-15,30,52,18,-48,-12,39,44,40,31,54,32,4,8,12,22,58,37,20,13,2,3,14,14,22,29,15,3,0,-7,14,18,2,3,24,-1,-4,-2,10,21,-2,11,25,19,-4,-26,4,-17,-20,-18,-26,-38,-16],
[-8,-13,-9,-6,-5,-9,-16,-22,-8,0,10,-12,1,-18,1,-12,2,4,8,4,-4,19,19,5,-3,13,13,19,18,5,4,3,-7,2,17,29,12,7,-7,-9,-14,-4,14,22,16,5,-11,-18,-19,-25,-13,-3,-2,-34,-21,-27,-13,-9,-39,-11,-16,-42,-5,-15],
[28,44,35,50,62,11,30,40,22,34,60,63,79,71,26,44,0,21,28,42,18,52,61,17,-20,-9,0,21,26,29,-3,-16,-35,-27,-14,0,-3,-2,7,-23,-47,-34,-21,-28,0,0,-7,-35,-37,-19,-21,-12,1,10,-16,-70,-17,-21,-3,1,3,-8,-27,-5],
[11,11,11,10,8,17,10,5,18,18,14,9,3,4,9,12,14,9,13,2,6,5,-3,6,14,16,14,1,7,4,12,5,10,9,9,8,-8,-1,-1,-9,1,-3,-10,-11,-16,-12,-10,-17,-15,-8,-6,-5,-16,-15,-17,1,-11,-9,-9,-7,-20,-4,0,-44],
[-21,2,33,13,56,43,42,38,-18,-34,4,1,-10,55,30,44,-10,-18,5,16,31,58,49,37,-23,-21,-12,-4,7,11,-6,12,-6,-29,-3,-5,-3,-14,4,-1,-7,2,-2,0,-7,-3,11,-2,-34,-14,10,5,7,13,0,1,-6,-22,-11,0,-8,-27,-33,-50],
[-6,24,24,27,25,17,10,17,-14,24,36,43,60,24,29,-4,-18,7,9,52,49,33,20,3,3,25,27,48,61,45,56,31,-16,26,19,49,36,37,39,22,-17,-22,20,7,12,16,10,2,-21,-23,-29,-24,-13,-28,-37,-31,-33,-31,-26,-53,-8,-35,-22,-42],
[-65,23,16,-14,-56,-33,2,13,28,-1,-19,-7,-7,-5,-37,-28,-8,22,1,-15,-19,0,15,-20,-15,-20,-14,-28,-31,-25,-13,-36,-46,0,-30,-41,-50,-41,-34,-51,-11,-16,-34,-48,-50,-37,-18,-25,0,-4,-10,-64,-65,-17,7,27,-15,43,15,-52,-6,-17,58,22],
[-74,-34,-17,-15,-10,20,6,-18,-16,15,16,17,26,32,28,19,11,13,24,26,28,28,18,19,-6,24,26,30,31,32,31,4,-12,3,19,33,27,28,15,-8,-18,1,16,22,24,18,3,-18,-23,-8,7,13,17,5,-15,-25,-52,-33,-22,-10,-41,-22,-50,-50]
];
const MV = [0, 82, 337, 365, 477, 1025, 0], EV = [0, 94, 281, 297, 512, 936, 0], PH = [0, 0, 1, 1, 2, 4, 0];
const VV = [0, 1, 3, 3, 5, 9, 10], VP = [0, 100, 320, 330, 500, 950, 0]; // ordering values / delta-pruning values
const SV = [0, 100, 320, 330, 500, 950, 2e4], DR = [-16, -1, 1, 16, -17, -15, 15, 17], NO = [-33, -31, -18, -14, 14, 18, 31, 33]; // SEE values / ray + knight offsets
const PM = [0, 3, 8, 16, 30, 50], PE = [0, 8, 18, 38, 70, 110];       // passed pawn bonus by advancement (rows from start)
const BP = [3, 66], DP = [22, 15], IP = [6, 4], RF = [50, 0, 18, 30]; // bishop pair; doubled / isolated pawn penalty; rook on an open / half-open file (mg, eg each)
const KO = 33, KA = 21;                                               // king safety (mg): no own pawn on the king's file / on a neighbouring file
const MG = new Int16Array(2048), EG = new Int16Array(2048);          // [piece << 7 | s88], white POV, black negated
const CWD = new Int32Array(16);                                       // piece -> 4-bit counter of its type (P N B R Q) in a per-colour count word
for (let t = 1; t < 7; t++) for (let s = 0; s < 64; s++) {
  const k = s ^ 56, a = PT[t * 2 - 2], e = PT[t * 2 - 1], q = C.S88[s];
  MG[t << 7 | q] = MV[t] + a[s]; EG[t << 7 | q] = EV[t] + e[s];
  MG[(t | 8) << 7 | q] = -(MV[t] + a[k]); EG[(t | 8) << 7 | q] = -(EV[t] + e[k]);
}
for (let t = 1; t < 6; t++) CWD[t] = CWD[t | 8] = 1 << (t - 1) * 4;
// 0x88 tables indexed by (square difference + 119): DS (engine) step of the line joining two squares (0 = none), KN knight jump
const KN = new Uint8Array(239), rl = s => s * s === 1 || s * s === 256; // rl: step along a rank / file
for (const d of [-33, -31, -18, -14, 14, 18, 31, 33]) KN[119 + d] = 1;
const LR = new Int8Array(4096); // late-move-reduction table [depth << 6 | moveNumber]
for (let d = 1; d < 64; d++) for (let c = 1; c < 64; c++) LR[d << 6 | c] = Math.max(0, (0.6 + Math.log(d) * Math.log(c) / 2.4) | 0);

function makeAI() {
  let g, b, rng = Math.random, nodes = 0, nMax = 0, tEnd = 0, stop = false, free = false, qMax = 99, age = 0;
  let TT, tmk = 0, tb = 0; // transposition table, 3 ints per slot: check word / move / (score16 | depth8 << 16 | flag2 << 24 | age6 << 26)
  const mbuf = new Int32Array(MM * (MAXP + 2)), sbuf = new Int32Array(MM * (MAXP + 2));
  const hist = new Int32Array(32768), ch = new Int16Array(294912), cmv = new Int32Array(1024), pk = new Int32Array(MAXP + 2), kil = new Int32Array(MAXP * 2 + 4), ql = new Int32Array(MAXP * 48);
  const wc = new Int8Array(10), bc = new Int8Array(10), wa = new Int8Array(10), wb = new Int8Array(10);
  const sg = new Int32Array(34), rs = new Int32Array(34), rp = new Int32Array(34); // SEE scratch
  const ba = new Int8Array(10), bb = new Int8Array(10), cnt = new Int8Array(16), NPM = new Int32Array(2);
  // Incremental evaluation state: 8 words per ply, kept by mk()/mn()/um() next to g.make()/makeNull()/unmake():
  // mg, eg (PST sums, white POV) | pawn Zobrist lo, hi | piece counts white, black (4 bits each: P N B R Q) | rooks per file white, black (4 bits each)
  const ST = new Int32Array((MAXP + 8) << 3);
  let sd = 0; // current record
  const PBITS = 12, PMK = (1 << PBITS) - 1; // pawn-structure cache: key lo/hi, mg/eg score, 32 bytes of per-file data (pawn counts w/b, last pawn row w/b)
  const PKL = new Int32Array(1 << PBITS).fill(1), PKH = new Int32Array(1 << PBITS).fill(1), PMG = new Int16Array(1 << PBITS), PEG = new Int16Array(1 << PBITS), PA = new Int8Array(32 << PBITS), PW = new Int32Array(2 << PBITS); // PW: per colour, 4 bits per file = row of an advanced (rank 4+) passer

  // May the quiet move m give check? Exact for direct and discovered checks (also reports illegal moves); true when unsure (castling).
  function chk(m) {
    const us = g.stm, ek = g.ksq[us ^ 1], f = m & 127, t = (m >> 7) & 127, pt = b[f] & 7;
    if (m & F_CASTLE) return true;
    let d = ek - t, s, x;
    if (pt === 1) { if (us ? d === 15 || d === 17 : d === -15 || d === -17) return true; }
    else if (pt === 2) { if (KN[119 + d]) return true; }
    else if (pt > 2 && pt < 6 && (s = DS[119 + d]) !== 0 && (pt === 5 || rl(s) === (pt === 4))) {
      for (x = t + s; x !== ek && (x === f || b[x] === 0); x += s);
      if (x === ek) return true;
    }
    d = f - ek; s = DS[119 + d];
    if (s !== 0) { // from-square on a line with their king: discovered check if a slider of ours stands behind it
      for (x = ek + s; x !== f && b[x] === 0; x += s);
      if (x === f && DS[119 + t - ek] !== s) {
        for (x = f + s; !(x & 0x88); x += s) {
          const q = b[x];
          if (q !== 0) { if ((q >> 3) === us && ((q & 7) === 5 || (q & 7) === (rl(s) ? 4 : 3))) return true; break; }
        }
      }
    }
    return false;
  }

  const cm = s => { const r = s >> 4, f = s & 7; return (r < 4 ? 3 - r : r - 4) + (f < 4 ? 3 - f : f - 4); };

  function bcol() { // bishop square colours present (bit 0 / 1)
    let bm = 0;
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if ((b[r << 4 | f] & 7) === 3) bm |= 1 << ((r + f) & 1);
    return bm;
  }

  // add (sg = 1) / remove (-1) piece p on square s in state record o
  function ad(o, p, s, sg) {
    const c = p >> 3, t = p & 7;
    ST[o] += sg * MG[p << 7 | s]; ST[o + 1] += sg * EG[p << 7 | s]; ST[o + 4 + c] += sg * CWD[p];
    if (t === 1) { ST[o + 2] ^= ZL[p << 7 | s]; ST[o + 3] ^= ZH[p << 7 | s]; }
    else if (t === 4) ST[o + 6 + c] = ST[o + 6 + c] + (sg << ((s & 7) << 2)) | 0;
  }

  // state record 0 from the board
  function ini() {
    sd = 0; ST.fill(0, 0, 8);
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if (b[r << 4 | f]) ad(0, b[r << 4 | f], r << 4 | f, 1);
  }

  // g.make(m, ck) + state record sd -> sd + 1; false (nothing changed) when m is illegal
  function mk(m, ck) {
    const f = m & 127, t = (m >> 7) & 127, p = b[f], pr = (m >> 14) & 7, us = p >> 3;
    let cs = t;
    if (m & F_EP) cs += us ? -16 : 16;
    const cp = b[cs];
    if (!g.make(m, ck)) return false;
    const o = (sd++ << 3) + 8;
    for (let k = 0; k < 8; k++) ST[o + k] = ST[o + k - 8];
    if (cp) ad(o, cp, cs, -1);
    ad(o, p, f, -1); ad(o, pr ? pr | us << 3 : p, t, 1);
    if (m & F_CASTLE) { const q = 4 | us << 3, x = t > f ? t + 1 : t - 2; ad(o, q, x, -1); ad(o, q, (f + t) >> 1, 1); }
    return true;
  }
  function mn() { // null move
    g.makeNull();
    const o = (sd++ << 3) + 8;
    for (let k = 0; k < 8; k++) ST[o + k] = ST[o + k - 8];
  }
  function um() { g.unmake(); sd--; }

  // [endgame] passed pawn of colour w on row r, file f, rank 4+: its stop square should be far from the enemy king and near ours
  // (eg only, own POV; stop-square distances capped at 5). Self-play: ~ +35 Elo at 10k nodes/move, ~ +15 at 80k (search sees fewer of these races).
  function ppk(w, r, f) {
    const d = w ? r - 1 : 6 - r;
    if (d < 2) return 0;
    const sr = w ? r + 1 : r - 1, ke = g.ksq[w ^ 1], ko = g.ksq[w];
    const e = Math.max(Math.abs((ke >> 4) - sr), Math.abs((ke & 7) - f)), o = Math.max(Math.abs((ko >> 4) - sr), Math.abs((ko & 7) - f));
    return (d - 1) * (8 * (e > 5 ? 5 : e) - 3 * (o > 5 ? 5 : o));
  }

  // pawn-structure cache entry (doubled / isolated / passed pawns + per-file data for the rook and king-shield terms)
  function pe(ix, lo, hi) {
    for (let c = 0; c < 10; c++) { wc[c] = bc[c] = 0; wa[c] = bb[c] = 8; wb[c] = ba[c] = -1; }
    for (let r = 1; r < 7; r++) for (let f = 0; f < 8; f++) {
      const p = b[r << 4 | f], c = f + 1;
      if (p === 1) { wc[c]++; if (wa[c] === 8) wa[c] = r; wb[c] = r; }
      else if (p === 9) { bc[c]++; if (bb[c] === 8) bb[c] = r; ba[c] = r; }
    }
    let mg = 0, eg = 0, pw = 0, pb = 0;
    for (let c = 1; c < 9; c++) {
      const w = wc[c], k = bc[c], j = (ix << 5) + c - 1;
      if (w) {
        if (w > 1) { mg -= DP[0] * (w - 1); eg -= DP[1] * (w - 1); }
        if (!wc[c - 1] && !wc[c + 1]) { mg -= IP[0] * w; eg -= IP[1] * w; }
        const r = wa[c];
        if (bb[c - 1] >= r && bb[c] >= r && bb[c + 1] >= r) { mg += PM[6 - r]; eg += PE[6 - r]; if (r < 5) pw |= r << (c - 1 << 2); }
      }
      if (k) {
        if (k > 1) { mg += DP[0] * (k - 1); eg += DP[1] * (k - 1); }
        if (!bc[c - 1] && !bc[c + 1]) { mg += IP[0] * k; eg += IP[1] * k; }
        const r = ba[c];
        if (wb[c - 1] <= r && wb[c] <= r && wb[c + 1] <= r) { mg -= PM[r - 1]; eg -= PE[r - 1]; if (r > 2) pb |= r << (c - 1 << 2); }
      }
      PA[j] = w; PA[j + 8] = k; PA[j + 16] = wb[c]; PA[j + 24] = bb[c];
    }
    PKL[ix] = lo; PKH[ix] = hi; PMG[ix] = mg; PEG[ix] = eg; PW[ix << 1] = pw; PW[ix << 1 | 1] = pb;
  }

  // Static evaluation, side-to-move POV. Tapered mg/eg; mirror-symmetric by construction.
  function evaluate() {
    const o = sd << 3;
    for (let k = 0; k < 5; k++) { cnt[k + 1] = ST[o + 4] >> 4 * k & 15; cnt[k + 9] = ST[o + 5] >> 4 * k & 15; } // piece counts as in cnt[piece code]
    NPM[0] = cnt[2] + cnt[3] + cnt[4] + cnt[5]; NPM[1] = cnt[10] + cnt[11] + cnt[12] + cnt[13];
    if (!cnt[1] && !cnt[9] && !cnt[4] && !cnt[5] && !cnt[12] && !cnt[13] &&
        (NPM[0] + NPM[1] <= 1 || (!cnt[2] && !cnt[10] && bcol() !== 3))) return 0; // dead material (same rule as the engine)
    let mg = ST[o], eg = ST[o + 1], ph = cnt[2] + cnt[3] + cnt[10] + cnt[11] + 2 * (cnt[4] + cnt[12]) + 4 * (cnt[5] + cnt[13]);
    if (cnt[3] > 1) { mg += BP[0]; eg += BP[1]; }
    if (cnt[11] > 1) { mg -= BP[0]; eg -= BP[1]; }
    const lo = ST[o + 2], hi = ST[o + 3], ix = lo & PMK, pa = ix << 5;
    if (PKL[ix] !== lo || PKH[ix] !== hi) pe(ix, lo, hi);
    mg += PMG[ix]; eg += PEG[ix];
    const pw = PW[ix << 1], pb = PW[ix << 1 | 1];
    if (pw | pb) for (let f = 0; f < 8; f++) { // passer / king distance (depends on the kings, so it cannot live in the pawn cache)
      const rw = (pw >>> (f << 2)) & 15, rb = (pb >>> (f << 2)) & 15;
      if (rw) eg += ppk(0, rw, f);
      if (rb) eg -= ppk(1, rb, f);
    }
    for (let col = 0; col < 2; col++) { // rooks on open / half-open files
      const rk = ST[o + 6 + col];
      if (rk !== 0) for (let f = 0; f < 8; f++) {
        const n = (rk >>> (f << 2)) & 15;
        if (n !== 0 && !PA[pa + (col << 3) + f]) {
          const o = PA[pa + ((col ^ 1) << 3) + f] ? 2 : 0;
          if (col) { mg -= n * RF[o]; eg -= n * RF[o + 1]; } else { mg += n * RF[o]; eg += n * RF[o + 1]; }
        }
      }
    }
    for (let col = 0; col < 2; col++) { // king safety (middlegame only): own pawn missing on the king's file / on a neighbouring file
      const f = g.ksq[col] & 7, q = pa + (col << 3), x = (PA[q + f] ? 0 : KO) + (f > 0 && !PA[q + f - 1] ? KA : 0) + (f < 7 && !PA[q + f + 1] ? KA : 0);
      mg += col ? x : -x;
    }
    const mat = (cnt[1] - cnt[9]) * 100 + (cnt[2] - cnt[10]) * 320 + (cnt[3] - cnt[11]) * 330 + (cnt[4] - cnt[12]) * 500 + (cnt[5] - cnt[13]) * 950;
    if (ph <= 10 && (mat > 280 || mat < -280)) { // mop-up: drive the bare king to the edge, bring ours close
      const w = mat > 0 ? 0 : 1, l = w ^ 1, bare = NPM[l] === 0;
      if (NPM[w] > 0 && (bare || !cnt[1] && !cnt[9])) { // also pawnless piece endings (Q v R ...): tripled, the loser has pieces
        const x = g.ksq[w], y = g.ksq[l], r = y >> 4, f = y & 7;
        // B+N v K: the mate happens in a corner of the bishop's colour; otherwise any edge/corner will do (KBNK 56 -> 97 % mated in 100 moves)
        const e = bare && NPM[w] === 2 && cnt[w ? 11 : 3] && cnt[w ? 10 : 2] ? 70 * (14 - (bcol() & 1 ? Math.min(r + f, 14 - r - f) : Math.min(r + 7 - f, 7 - r + f))) : 10 * cm(y);
        const v = (e + 10 * (14 - Math.abs((x >> 4) - r) - Math.abs((x & 7) - f))) * (bare ? 1 : 3);
        eg += w ? -v : v;
      }
    }
    if (ph > 24) ph = 24;
    const s = ((mg * ph + eg * (24 - ph)) / 24) | 0;
    return (g.stm ? -s : s) + 6;
  }

  function alloc(bits) {
    if (TT && bits <= tb) return;
    tb = bits; const n = 1 << bits;
    TT = new Int32Array(n * 3); tmk = n - 1;
  }

  // square of the least valuable piece of colour c attacking `to`, or -1
  function lva(to, c) {
    const k = c << 3, f = c ? -1 : 1; let s, p, t, bt = 9, bs = -1;
    if (!((s = to + 15 * f) & 136) && b[s] === 1 + k) return s;
    if (!((s = to + 17 * f) & 136) && b[s] === 1 + k) return s;
    for (let i = 0; i < 8; i++) if (!((s = to + NO[i]) & 136) && b[s] === 2 + k) return s;
    for (let i = 0; i < 8; i++) {
      const d = DR[i]; s = to + d;
      while (!(s & 136) && !(p = b[s])) s += d;
      if (s & 136 || p >> 3 !== c) continue;
      t = p & 7;
      if (t < bt && (t === 5 || (i < 4 ? t === 4 : t === 3) || (t === 6 && s === to + d))) { bt = t; bs = s; }
    }
    return bs;
  }
  // static exchange evaluation of capture m, cp for the mover (swap algorithm, ignores pins; borrows the board)
  function see(m) {
    const fr = m & 127, to = (m >> 7) & 127, p = b[fr];
    let at = p & 7, c = (p >> 3) ^ 1, d = 0, n = 1, s;
    sg[0] = SV[m & F_EP ? 1 : b[to] & 7]; rs[0] = fr; rp[0] = p; b[fr] = 0;
    for (;;) {
      d++; sg[d] = SV[at] - sg[d - 1];
      if (sg[d] < 0 && sg[d - 1] > 0) break;
      if ((s = lva(to, c)) < 0) break;
      at = b[s] & 7; rs[n] = s; rp[n++] = b[s]; b[s] = 0; c ^= 1;
    }
    while (n--) b[rs[n]] = rp[n];
    while (--d) sg[d - 1] = -(sg[d] > -sg[d - 1] ? sg[d] : -sg[d - 1]);
    return sg[0];
  }

  function hup(h, i, bo) { h[i] += bo - ((h[i] * (bo < 0 ? -bo : bo) / 16384) | 0); }
  const ckey = m => ((b[m & 127] & 7) - 1) * 64 + S64[(m >> 7) & 127]; // piece type + target square (continuation-history key)

  // move-ordering scores into sbuf[o..n); the best one (first of equals) goes to slot o, i.e. pick(o) is already done
  function sm(o, n, ttm, k1, k2, hb, pq) {
    const cm = pq ? cmv[g.stm << 9 | pq] : 0, cb = pq * 768 - 768 + g.stm * 384;
    let bi = o, bs = -3e9;
    for (let i = o; i < n; i++) {
      const m = mbuf[i], pr = (m >> 14) & 7;
      let s;
      if (m === ttm) s = 1e9;
      else if (pr) s = pr === 5 ? 1e7 + 900 + (m & F_CAP ? VV[b[(m >> 7) & 127] & 7] * 100 : 0) : -2e6;
      else if (m & F_CAP) {
        const v = VV[m & F_EP ? 1 : b[(m >> 7) & 127] & 7], a = VV[b[m & 127] & 7];
        s = 100 * v - a + (v < a && see(m) < 0 ? -1e6 : 1e7);
      }
      else s = m === k1 ? 6e6 : m === k2 ? 5.9e6 : m === cm ? 5.8e6 : hist[hb | (m & 16383)] + (pq ? ch[cb | ckey(m)] : 0);
      sbuf[i] = s;
      if (s > bs) { bs = s; bi = i; }
    }
    if (bi > o) { const m = mbuf[bi]; mbuf[bi] = mbuf[o]; sbuf[bi] = sbuf[o]; mbuf[o] = m; sbuf[o] = bs; }
  }

  // selection step: bring the best-scored remaining move to slot i
  function pick(i, n) {
    let j = i, bs = sbuf[i];
    const ub = sbuf[i - 1]; // nothing left can score higher than the previous pick (i > o)
    if (bs < ub) for (let k = i + 1; k < n; k++) if (sbuf[k] > bs) { bs = sbuf[k]; j = k; if (bs === ub) break; }
    const m = mbuf[j]; mbuf[j] = mbuf[i]; sbuf[j] = sbuf[i]; mbuf[i] = m; sbuf[i] = bs;
    return m;
  }

  function tick() { if (++nodes > nMax || (!(nodes & 1023) && Date.now() > tEnd)) { if (!free) stop = true; } }

  // quiescence: captures + queen promotions; full evasion search when in check
  function qs(a, bt, ply, qd, ck) { // ck: side to move in check? 1 / 0, or -1 = not known yet
    tick();
    if (stop) return 0;
    const inChk = ck < 0 ? g.inCheck() : ck > 0, a0 = a, hi = g.hHi, ix = (g.hLo & tmk) * 3, tt = qMax > 90;
    let best = -INF, sp = 0, ttm = 0, bm = 0;
    if (tt && TT[ix] === hi) {
      const e = TT[ix + 2]; ttm = TT[ix + 1];
      if (bt - a < 2) {
        let v = (e & 0xFFFF) - 32768; const fl = (e >>> 24) & 3;
        if (v > MT) v -= ply; else if (v < -MT) v += ply;
        if (fl === 0 || (fl === 1 ? v >= bt : v <= a)) return v;
      }
    }
    if (!inChk) {
      sp = best = evaluate();
      if (sp >= bt || qd >= qMax || ply >= MAXP) return sp;
      if (sp > a) a = sp;
    } else if (qd > 12 || ply >= MAXP) return evaluate();
    const o = ply * MM, n = g.gen(mbuf, o, !inChk);
    sm(o, n, ttm, 0, 0, g.stm << 14, 0);
    let mc = 0;
    for (let i = o; i < n; i++) {
      const m = i > o ? pick(i, n) : mbuf[i], to = (m >> 7) & 127;
      if (!inChk) {
        if (sbuf[i] < 0) break; // only losing captures (SEE < 0) are left
        if (sp + VP[m & F_EP ? 1 : b[to] & 7] + ((m >> 14) & 7 ? 800 : 200) <= a) continue; // delta pruning
      }
      if (!mk(m, inChk | 0)) continue;
      mc++;
      const v = -qs(-bt, -a, ply + 1, qd + 1, -1);
      um();
      if (stop) return 0;
      if (v > best) { best = v; bm = m; if (v > a) { a = v; if (v >= bt) break; } }
    }
    if (inChk && !mc) return ply - MATE;
    if (tt) {
      const e = TT[ix + 2], dp = (e >>> 16) & 255;
      const same = TT[ix] === hi;
      if (same ? !dp : (e >>> 26) !== age || dp < 2) {
        let v = best;
        if (v > MT) v += ply; else if (v < -MT) v -= ply;
        TT[ix] = hi; TT[ix + 1] = bm || (same ? TT[ix + 1] : 0);
        TT[ix + 2] = (v + 32768) | (best >= bt ? 1 : best > a0 ? 0 : 2) << 24 | age << 26;
      }
    }
    return best;
  }

  function search(d, a, bt, ply, nul, ck) { // ck: side to move in check? 1 / 0, or -1 = not known yet
    const pv = bt - a > 1, inChk = ck < 0 ? g.inCheck() : ck > 0;
    if (g.hm >= 100) return inChk && !g.hasLegalMove() ? ply - MATE : 0;
    if (g.repCount() > 0) return 0;
    if (ply >= MAXP - 1) return evaluate();
    if (inChk) d++;
    if (d <= 0) return qs(a, bt, ply, 0, inChk ? 1 : 0);
    tick();
    if (stop) return 0;
    if (a < ply - MATE) a = ply - MATE;               // mate-distance pruning
    if (bt > MATE - ply - 1) bt = MATE - ply - 1;
    if (a >= bt) return a;
    const hi = g.hHi, ix = (g.hLo & tmk) * 3;
    let ttm = 0, tv = 0, tfl = 3, tdp = 0;
    if (TT[ix] === hi) {
      const e = TT[ix + 2]; ttm = TT[ix + 1];
      tv = (e & 0xFFFF) - 32768; tfl = (e >>> 24) & 3; tdp = (e >>> 16) & 255;
      if (tv > MT) tv -= ply; else if (tv < -MT) tv += ply;
      if (!pv && tdp >= d && (tfl === 0 || (tfl === 1 ? tv >= bt : tv <= a)) && ((e >>> 26) === age || (tv < 20000 && tv > -20000))) return tv; // mate-scale bounds from an earlier move are not trusted (they carry no gradient)
    }
    if (!ttm && d >= 4) d--;                           // internal iterative reduction: no hash move, so the ordering is poor
    let ev = 0;
    if (!inChk && !pv) {
      ev = evaluate();
      if (d <= 5 && ev - 90 * d >= bt) return ev;      // reverse futility
      if (nul && d >= 3 && ev >= bt && NPM[g.stm] > 0) { // null move
        mn(); pk[ply + 1] = 0;
        const v = -search(d - 3 - (d >= 6) - (ev - bt > 200), -bt, 1 - bt, ply + 1, false, 0);
        um();
        if (stop) return 0;
        if (v >= bt) return v > MT ? bt : v;
      }
    }
    if (!pv && !inChk && d >= 6 && bt < MT && bt > -MT && (tfl === 1 || tfl === 3 || tdp < d - 3 || tv >= bt + 150)) { // probcut: a capture that holds well above beta in a shallower search
      const rb = bt + 150, po = ply * MM, pn = g.gen(mbuf, po, true);
      sm(po, pn, 0, 0, 0, 0, 0);
      for (let i = po, tr = 0; i < pn && tr < 4; i++) {
        const m = i > po ? pick(i, pn) : mbuf[i];
        if (sbuf[i] < 0) break;                           // only losing captures (SEE < 0) are left
        if (ev + VP[m & F_EP ? 1 : b[(m >> 7) & 127] & 7] + (((m >> 14) & 7) === 5 ? 880 : 80) < rb || !mk(m, 0)) continue;
        pk[ply + 1] = ((b[(m >> 7) & 127] & 7) - 1) * 64 + S64[(m >> 7) & 127] + 1;
        tr++;
        let v = -qs(-rb, 1 - rb, ply + 1, 0, -1);
        if (v >= rb) v = -search(d - 4, -rb, 1 - rb, ply + 1, true, -1);
        um();
        if (stop) return 0;
        if (v >= rb) return v;
      }
    }
    const o = ply * MM, n = g.gen(mbuf, o, false), hb = g.stm << 14, k1 = kil[ply * 2], k2 = kil[ply * 2 + 1], a0 = a, qo = ply * 48;
    sm(o, n, ttm, k1, k2, hb, pk[ply]);
    let best = -INF, bm = 0, mc = 0, qn = 0;
    for (let i = o; i < n; i++) {
      const m = i > o ? pick(i, n) : mbuf[i], quiet = !(m & F_CAP) && !((m >> 14) & 7);
      // late quiet non-checking moves are pruned (futility / move-count): once that holds, skip them without make() unless they may give check
      if (quiet && mc > 0 && !pv && !inChk && ((d <= 3 && ev + 100 + 90 * d <= a) || (d <= 4 && mc >= 5 + d * d)) && !chk(m)) continue;
      if (!mk(m, inChk | 0)) continue;
      mc++;
      pk[ply + 1] = ((b[(m >> 7) & 127] & 7) - 1) * 64 + S64[(m >> 7) & 127] + 1;
      const gv = quiet && g.inCheck(), ckc = quiet ? (gv ? 1 : 0) : -1;
      if (quiet && !pv && !inChk && !gv && mc > 1 && ((d <= 3 && ev + 100 + 90 * d <= a) || (d <= 4 && mc > 5 + d * d))) { um(); continue; }
      const nd = d - 1;
      let v;
      if (mc === 1) v = -search(nd, -bt, -a, ply + 1, true, ckc);
      else {
        let r = 0;
        if (d >= 3 && mc > 3 && quiet && !inChk && !gv) {
          const h = (hist[hb | (m & 16383)] / 64) | 0; // history: well-scored moves are reduced less, badly scored ones more
          r = LR[(d < 63 ? d : 63) << 6 | (mc < 63 ? mc : 63)] + (pv ? 0 : 1) - (m === k1 || m === k2 ? 1 : 0) - (h > 1 ? 1 : h < -2 ? -2 : h);
          if (r > nd - 1) r = nd - 1;
          if (r < 0) r = 0;
        } else if (d >= 3 && !pv && !inChk && !quiet && (m & F_CAP) && !((m >> 14) & 7) && sbuf[i] < 0 && !g.inCheck()) r = 1; // losing capture (SEE < 0) that does not give check
        v = -search(nd - r, -a - 1, -a, ply + 1, true, ckc);
        if (v > a && r > 0) v = -search(nd, -a - 1, -a, ply + 1, true, ckc);
        if (v > a && v < bt) v = -search(nd, -bt, -a, ply + 1, true, ckc);
      }
      um();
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
              hup(hist, hb | (m & 16383), bo);
              for (let j = 0; j < qn - 1; j++) hup(hist, hb | (ql[qo + j] & 16383), -bo);
              const q = pk[ply];
              if (q) {
                const c = q * 768 - 768 + g.stm * 384; cmv[g.stm << 9 | q] = m;
                hup(ch, c | ckey(m), bo);
                for (let j = 0; j < qn - 1; j++) hup(ch, c | ckey(ql[qo + j]), -bo);
              }
            }
            break;
          }
        }
      }
    }
    if (!mc) return inChk ? ply - MATE : 0;
    const e = TT[ix + 2];
    if (TT[ix] === hi || (e >>> 26) !== age || d >= ((e >>> 16) & 255) - 1) {
      let v = best;
      if (v > MT) v += ply; else if (v < -MT) v -= ply;
      if (!bm && TT[ix] === hi) bm = TT[ix + 1];
      TT[ix] = hi; TT[ix + 1] = bm;
      TT[ix + 2] = (v + 32768) | (d > 255 ? 255 : d) << 16 | (best >= bt ? 1 : best > a0 ? 0 : 2) << 24 | age << 26;
    }
    return best;
  }

  // Pick a move: returns {move (int, 0 = none), uci, depth, score (cp, stm POV), nodes}
  function think(game, level, opt) {
    opt = opt || {};
    g = game; b = g.b; rng = opt.rng || Math.random; ini();
    const L = opt.L || LV[Math.min(20, Math.max(1, level | 0 || 1)) - 1]; // opt.L: parameter row override (calibration harness)
    const maxD = Math.max(1, opt.depth || L[0]), maxN = opt.nodes || L[1] * (opt.nodeScale || 1), maxT = opt.time || L[2] * (opt.timeScale || 1);
    const qm = L[3], noise = L[4], T = L[5], blun = L[6], pm = L[7];
    alloc(Math.min(opt.ttBits || 20, Math.max(14, Math.min(20, Math.ceil(Math.log2(Math.min(maxN, maxT * 1500, Math.pow(4, maxD + 3))))))));  // opt.ttBits: TT size cap (Kindle build)
    age = (age + 1) & 63; for (let i = 0; i < 32768; i++) hist[i] >>= 1; for (let i = 0; i < 294912; i++) ch[i] >>= 1; cmv.fill(0); kil.fill(0);
    nodes = 0; stop = false; free = true; nMax = maxN; qMax = qm;
    const t0 = Date.now(); tEnd = t0 + maxT;
    const softEnd = t0 + maxT * 0.9; // an aborted iteration costs nothing (improvements are kept)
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
          mk(rm[i]); pk[1] = ((b[(rm[i] >> 7) & 127] & 7) - 1) * 64 + S64[(rm[i] >> 7) & 127] + 1;
          const al = bf === -INF ? -INF : bf - M;
          let v;
          if (pm < 1 && g.inCheck() && !g.hasLegalMove()) v = rng() < pm ? MATE : -evaluate(); // mate in 1: seen with prob m
          else v = -search(d - 1, -INF, -al, 1, true, -1);
          um();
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
    const nz = rm.map(m => ((m >> 14) & 7) === 5 ? noise : Math.round((rng() * 2 - 1) * noise)); // queen promotions get the top of the noise range (not postponed)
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
          const m = rm[i];
          if (al > MT || al < -MT && al > -INF) nz[i] = 0; // noise must never reorder mate scores (slower mate / faster loss)
          const z = nz[i], sv = c => c > MT || c < -MT ? (nz[i] = 0, -c) : z - c;
          mk(m); pk[1] = ((b[(m >> 7) & 127] & 7) - 1) * 64 + S64[(m >> 7) & 127] + 1;
          let v;
          if (i === 0) v = sv(search(d - 1, z - bt, z - al, 1, true, -1));
          else {
            v = sv(search(d - 1, z - al - 1, z - al, 1, true, -1));
            if (v > al && v < bt) v = sv(search(d - 1, z - bt, z - al, 1, true, -1));
          }
          um();
          if (stop) break;
          if (v > bs) { bs = v; if (v > al) { al = v; ib = i; is = v; cm = m; cs = v - nz[i]; if (v >= bt) break; } }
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

  function reset() { if (TT) TT.fill(0); hist.fill(0); ch.fill(0); cmv.fill(0); }
  return { think, evaluate: game => { g = game; b = g.b; ini(); return evaluate(); }, see: (game, m) => { g = game; b = g.b; return see(m); }, reset, tt: () => ({ T: TT }) };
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
