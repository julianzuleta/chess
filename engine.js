/* chess/engine.js — standard-chess rules engine. Global `Chess` (self.Chess / module.exports). ES2017, no deps.
 *
 * The public contract (squares 0..63 a8=0, Move helpers, Game API, rec shape) is in ARCHITECTURE.md and sits on top
 * of the low-level layer below. THE LOW-LEVEL LAYER IS WHAT ai.js SHOULD USE; everything documented here is stable.
 *
 * ======================= LOW-LEVEL API FOR THE SEARCH =======================
 * BOARD  g.b : Int8Array(128), 0x88 layout, index s88 = (row << 4) | col, row 0 = rank 8, col 0 = file a
 *        (a8 = 0x00, h8 = 0x07, a1 = 0x70, h1 = 0x77). Off-board test: (s88 & 0x88) !== 0. Valid squares are
 *        row 0..7, col 0..7, so loop `for r<8, f<8: p = g.b[r << 4 | f]`. The public 0..63 square (also the natural
 *        PST index, PST[0] = a8) is sq64 = r*8+f = (s88 + (s88 & 7)) >> 1. Tables: Chess.S88[sq64] -> s88,
 *        Chess.S64[s88] -> sq64 (-1 off-board); Chess.name88(s88) -> 'e4'. Up = -16 for White, +16 for Black.
 *        g.b (and g.ksq) are allocated once per Game and never replaced, so you may cache the reference.
 * PIECE  code = type | (colour << 3); type P=1 N=2 B=3 R=4 Q=5 K=6; colour 0 = white, 1 = black; 0 = empty.
 *        White 1..6, Black 9..14. type = p & 7, colour = p >> 3. Chess.P..Chess.K export the type constants.
 * STATE  g.stm (0 white / 1 black, side to move; note g.turn is the 'w'/'b' string getter), g.castle (bit mask:
 *        1 = white O-O, 2 = white O-O-O, 4 = black O-O, 8 = black O-O-O), g.ep (en-passant target s88 right after a
 *        double push, else -1; set even if nobody can capture), g.hm (halfmove clock), g.fullmove, g.ksq (Int32Array(2),
 *        s88 of each king, indexed by colour), g.ply (number of moves currently on the undo stack, incl. null moves),
 *        g.hLo / g.hHi (current Zobrist hash, two int32 — use as the 64-bit TT key; see HASH).
 * MOVE   int > 0 (0 = none): bits 0-6 from s88 | bits 7-13 to s88 | bits 14-16 promotion piece TYPE (0 none, 2 N, 3 B,
 *        4 R, 5 Q) | flags: Chess.F_EP (1<<17) en-passant capture, Chess.F_CASTLE (1<<18) castling (a KING move e1->g1
 *        etc.; make() moves the rook), Chess.F_DP (1<<19) double pawn push, Chess.F_CAP (1<<20) capture (also set
 *        for en passant). So from = m & 127, to = (m >> 7) & 127, promo type = (m >> 14) & 7, `m & 16383` = from|to
 *        (14-bit key, e.g. for history tables), `m & 0x1FFFF` = from|to|promo. Captured piece = g.b[to] read BEFORE
 *        make() (for F_EP it is the enemy pawn; MVV-LVA: victim g.b[to] or pawn, attacker g.b[from]). The same
 *        from/to/promo always yields the same int wherever it is generated (killers / TT moves are comparable by ==),
 *        but never pass make() a move that wasn't generated for the exact position (use g.isLegal(m) to validate a
 *        TT/killer move of unknown origin — it regenerates, so it is slowish; cheaper: look it up in your gen list).
 * GEN    n = g.gen(buf, off, capsOnly): writes PSEUDO-LEGAL moves into Int32Array `buf` starting at index `off`,
 *        returns the end index (moves are buf[off..n)). capsOnly=false: every pseudo-legal move (all four promotions,
 *        castling only if king not in check and the f/d-square is not attacked; the destination square and own-king
 *        safety are verified by make()). capsOnly=true: all captures (incl. en passant) plus QUEEN promotions (with or
 *        without capture); no quiet moves, no underpromotions, no castling. A caps list is a subset of the full list
 *        (same ints). Reserve Chess.MAX_MOVES (320) slots per ply; keep one big buffer and pass the offset per ply.
 * MAKE   ok = g.make(m): plays m. Returns true (position changed — you MUST later call g.unmake()) or false when m
 *        leaves the mover's king attacked (position left untouched, nothing to unmake). Typical loop:
 *            const end = g.gen(buf, o, false);
 *            for (let i = o; i < end; i++) { const m = buf[i]; if (!g.make(m)) continue; ...search...; g.unmake(); }
 *            // no move made legal => g.inCheck() ? mated : stalemate
 *        make(m, 0): the optional 2nd argument 0 promises the side to move is NOT in check (faster legality test; same result).
 *        g.unmake(): undoes the last successful make()/makeNull() exactly (board, stm, castle, ep, hm, fullmove, ksq,
 *        hash restored from the typed-array undo stack: moves, captured piece, rights, ep, clock, hLo, hHi).
 *        g.makeNull(): passes the turn (clears ep, hm+1, hash updated); undo with g.unmake() (alias g.unmakeNull()).
 *        The caller must not null-move while in check. Repetition scans stop at a null move.
 * QUERY  g.isAttacked(s88, byColour) -> bool (any piece of that colour attacks the square; pawns/knights/kings/sliders);
 *        g.inCheck() -> side to move's king attacked; g.hasLegalMove() -> bool (early exit);
 *        g.isLegal(m) -> bool; g.insufficient() -> bool (dead-material draw); g.perft(depth) -> node count.
 * REPEAT g.repCount() -> how many EARLIER positions (same hash, same side to move, within the halfmove clock and not
 *        across a null move) equal the current one; g.isRepetition() = repCount() > 0 (the usual in-search draw test:
 *        score 0). The game history before the root counts, because the whole line lives on the same undo stack.
 *        Fifty-move: g.hm >= 100 (draw unless the position is checkmate). 3-fold in status() = repCount() >= 2.
 * HASH   Zobrist, two int32 (g.hLo, g.hHi), fixed seed (identical in every run/realm). Covers pieces, side to move,
 *        castling-rights mask, and the en-passant FILE only when the side to move has a LEGAL en-passant capture
 *        (a pawn beside the pushed pawn that is not pinned) — so FEN '-' vs an uncapturable ep square hash equal
 *        (FIDE-style repetition). Updated incrementally in make()/makeNull(), restored from the stack on unmake().
 *        g.hashFull() -> [lo, hi] recomputed from scratch (tests/debug only, allocates).
 * NOTES  The same Game instance holds the played line (high-level play/undo) and the search line; keep make/unmake
 *        balanced and never call play()/undo() mid-search. The undo stack grows automatically. Public Move helpers
 *        (Chess.moveFrom/moveTo/moveToUci) convert to 0..63 / UCI for output.
 * ===========================================================================
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Chess = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  const F_EP = 1 << 17, F_CASTLE = 1 << 18, F_DP = 1 << 19, F_CAP = 1 << 20;
  const MAX_MOVES = 320;
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const FILES = 'abcdefgh';
  const PROMO = ['', '', 'n', 'b', 'r', 'q']; // promotion piece type -> UCI letter
  const PCH = ['', 'P', 'N', 'B', 'R', 'Q', 'K', '', '', 'p', 'n', 'b', 'r', 'q', 'k']; // piece code -> FEN char
  const PSTR = PCH.map((c, i) => (c ? (i < 8 ? 'w' : 'b') + c.toUpperCase() : null));

  const NOFF = Int8Array.of(-33, -31, -18, -14, 14, 18, 31, 33);
  const KOFF = Int8Array.of(-17, -16, -15, -1, 1, 15, 16, 17);
  const SDIR = Int8Array.of(-16, -1, 1, 16, -17, -15, 15, 17); // 0..3 rook, 4..7 bishop
  const LB = new Int8Array(256); // lowest set bit of a byte
  for (let i = 1; i < 256; i++) LB[i] = i & 1 ? 0 : LB[i >> 1] + 1;
  const tg = (oc, c, s) => { oc[c << 1 | s >> 6] ^= 1 << (s >> 1 & 24 | s & 7); }; // toggle square s in colour c's occupancy words (rows 0-3 / 4-7)
  const DS = new Int8Array(239); // DS[119 + a - b] = unit step of the rank / file / diagonal joining squares a and b (0 = none)
  for (let i = 0; i < 8; i++) for (let k = 1; k < 8; k++) DS[119 + SDIR[i] * k] = SDIR[i];
  // castling-rights mask AND-ed whenever a piece moves from / to a square
  const CR = new Uint8Array(128).fill(15);
  CR[0x74] = 12; CR[0x77] = 14; CR[0x70] = 13; CR[0x04] = 3; CR[0x07] = 11; CR[0x00] = 7;

  const S88 = new Uint8Array(64), S64 = new Int8Array(128).fill(-1);
  for (let s = 0; s < 64; s++) { S88[s] = (s >> 3) << 4 | (s & 7); S64[S88[s]] = s; }

  // Zobrist keys (mulberry32, fixed seed -> deterministic everywhere)
  let seed = 0x2545F491;
  function rnd() {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) | 0;
  }
  const ZL = new Int32Array(16 << 7), ZH = new Int32Array(16 << 7); // [piece << 7 | s88]
  for (let p = 1; p < 15; p++) for (let s = 0; s < 128; s++) { ZL[p << 7 | s] = rnd(); ZH[p << 7 | s] = rnd(); }
  const CL = new Int32Array(16), CH = new Int32Array(16), EL = new Int32Array(8), EH = new Int32Array(8);
  for (let i = 0; i < 16; i++) { CL[i] = rnd(); CH[i] = rnd(); }
  for (let i = 0; i < 8; i++) { EL[i] = rnd(); EH[i] = rnd(); }
  const SL = rnd(), SH = rnd();

  const name88 = s => FILES[s & 7] + (8 - (s >> 4));
  const sqName = sq => FILES[sq & 7] + (8 - (sq >> 3));
  const sqIndex = n => {
    const f = typeof n === 'string' && n.length === 2 ? FILES.indexOf(n[0]) : -1, r = f < 0 ? -1 : '12345678'.indexOf(n[1]);
    return r < 0 ? -1 : (7 - r) * 8 + f;
  };
  const moveFrom = m => S64[m & 127];
  const moveTo = m => S64[(m >> 7) & 127];
  const movePromo = m => PROMO[(m >> 14) & 7];
  const moveToUci = m => name88(m & 127) + name88((m >> 7) & 127) + PROMO[(m >> 14) & 7];

  // Is square s (s88) attacked by a piece of colour c?
  function attacked(b, s, c) {
    const cm = c << 3;
    let d, p;
    if (c === 0) {
      d = s + 15; if (!(d & 0x88) && b[d] === 1) return true;
      d = s + 17; if (!(d & 0x88) && b[d] === 1) return true;
    } else {
      d = s - 15; if (!(d & 0x88) && b[d] === 9) return true;
      d = s - 17; if (!(d & 0x88) && b[d] === 9) return true;
    }
    const kn = 2 | cm, ki = 6 | cm;
    for (let i = 0; i < 8; i++) {
      d = s + NOFF[i]; if (!(d & 0x88) && b[d] === kn) return true;
      d = s + KOFF[i]; if (!(d & 0x88) && b[d] === ki) return true;
    }
    const rk = 4 | cm, bs = 3 | cm, qn = 5 | cm;
    for (let i = 0; i < 8; i++) {
      const dir = SDIR[i], w = i < 4 ? rk : bs;
      for (d = s + dir; !(d & 0x88); d += dir) {
        p = b[d];
        if (p !== 0) { if (p === w || p === qn) return true; break; }
      }
    }
    return false;
  }

  // can the side `stm` (to move, king on `ks`) capture a pawn en passant onto `ep` LEGALLY? (FIDE: a pinned capturer does not
  // make the position different, so it must not enter the hash); the capture is played on the board and taken back
  function epCap(b, ep, stm, ks) {
    const r = ep + (stm ? -16 : 16), pc = 1 | stm << 3, pp = b[r];
    for (let k = -1; k <= 1; k += 2) {
      const f = r + k;
      if ((f & 0x88) || b[f] !== pc) continue;
      b[f] = 0; b[r] = 0; b[ep] = pc;
      const ok = !attacked(b, ks, stm ^ 1);
      b[ep] = 0; b[r] = pp; b[f] = pc;
      if (ok) return true;
    }
    return false;
  }

  function hashOf(b, stm, castle, ep) {
    let lo = CL[castle], hi = CH[castle], ks = 0;
    for (let s = 0; s < 120; s++) {
      if (s & 0x88) { s += 7; continue; }
      const p = b[s];
      if (p) { lo ^= ZL[p << 7 | s]; hi ^= ZH[p << 7 | s]; if (p === (6 | stm << 3)) ks = s; }
    }
    if (stm) { lo ^= SL; hi ^= SH; }
    if (ep >= 0 && epCap(b, ep, stm, ks)) { lo ^= EL[ep & 7]; hi ^= EH[ep & 7]; }
    return [lo, hi];
  }

  const bad = why => { throw new Error('Invalid FEN: ' + why); };

  class Game {
    constructor(fen) {
      this.cap = 512; // undo-stack capacity (grows)
      this.uM = new Int32Array(512); this.uC = new Int8Array(512); this.uCr = new Int8Array(512);
      this.uEp = new Int8Array(512); this.uHm = new Int32Array(512);
      this.uHl = new Int32Array(512); this.uHh = new Int32Array(512);
      this.ksq = new Int32Array(2);
      this.oc = new Int32Array(4); // occupancy bits per colour (see tg): gen() walks the set bits instead of scanning 64 squares
      this.b = new Int8Array(128);
      this.stm = 0; this.castle = 0; this.ep = -1; this.hm = 0; this.fullmove = 1; this.ply = 0;
      this.hLo = 0; this.hHi = 0;
      this.recs = [];
      this._buf = new Int32Array(MAX_MOVES * 2); // [0..MAX): legalMoves/san/findMove/isLegal; [MAX..2MAX): hasLegalMove
      this._load(fen == null ? START_FEN : fen);
      this.startFen = this.fen();
    }

    get turn() { return this.stm ? 'b' : 'w'; }

    _load(fen) {
      if (typeof fen !== 'string') bad('not a string');
      const f = fen.trim().split(/\s+/);
      if (f.length < 4 || f.length > 6) bad('expected 4-6 fields');
      const rows = f[0].split('/');
      if (rows.length !== 8) bad('need 8 ranks');
      const b = new Int8Array(128), ksq = [-1, -1], kc = [0, 0], pc = [0, 0], tot = [0, 0];
      for (let r = 0; r < 8; r++) {
        let c = 0, prevDigit = false;
        for (const ch of rows[r]) {
          if (ch >= '1' && ch <= '8') {
            if (prevDigit) bad('adjacent digits');
            c += +ch; prevDigit = true;
          } else {
            const t = 'PNBRQK'.indexOf(ch.toUpperCase());
            if (t < 0 || ch.length !== 1) bad('bad piece "' + ch + '"');
            if (c > 7) bad('rank too long');
            const col = ch === ch.toLowerCase() ? 1 : 0, s = r << 4 | c++;
            if (t === 0 && (r === 0 || r === 7)) bad('pawn on back rank');
            if (t === 5) { kc[col]++; ksq[col] = s; }
            if (t === 0) pc[col]++;
            tot[col]++;
            b[s] = t + 1 | col << 3; prevDigit = false;
          }
          if (c > 8) bad('rank too long');
        }
        if (c !== 8) bad('rank does not have 8 squares');
      }
      if (kc[0] !== 1 || kc[1] !== 1) bad('need exactly one king per side');
      if (pc[0] > 8 || pc[1] > 8 || tot[0] > 16 || tot[1] > 16) bad('too many pieces');
      if (f[1] !== 'w' && f[1] !== 'b') bad('side to move');
      const stm = f[1] === 'b' ? 1 : 0;
      let castle = 0;
      if (f[2] !== '-') {
        if (!/^[KQkq]{1,4}$/.test(f[2])) bad('castling field');
        for (const ch of f[2]) {
          const bit = 'KQkq'.indexOf(ch);
          if (castle & 1 << bit) bad('duplicate castling flag');
          castle |= 1 << bit;
        }
        // drop rights that have no king/rook at home
        if (b[0x74] !== 6 || b[0x77] !== 4) castle &= ~1;
        if (b[0x74] !== 6 || b[0x70] !== 4) castle &= ~2;
        if (b[0x04] !== 14 || b[0x07] !== 12) castle &= ~4;
        if (b[0x04] !== 14 || b[0x00] !== 12) castle &= ~8;
      }
      let ep = -1;
      if (f[3] !== '-') {
        if (!/^[a-h][36]$/.test(f[3])) bad('en-passant square');
        if (f[3][1] !== (stm ? '3' : '6')) bad('en-passant rank');
        ep = S88[sqIndex(f[3])];
        const pw = stm ? ep - 16 : ep + 16, from = stm ? ep + 16 : ep - 16; // pushed pawn / its origin
        if (b[ep] !== 0 || b[from] !== 0 || b[pw] !== (P | (stm ? 0 : 8))) ep = -1;
      }
      let hm = 0, fm = 1;
      if (f.length > 4) { if (!/^\d{1,5}$/.test(f[4])) bad('halfmove clock'); hm = +f[4]; }
      if (f.length > 5) { if (!/^\d{1,5}$/.test(f[5]) || +f[5] < 1) bad('fullmove number'); fm = +f[5]; }
      if (attacked(b, ksq[stm ^ 1], stm)) bad('side not to move is in check');
      this.b = b; this.ksq[0] = ksq[0]; this.ksq[1] = ksq[1];
      this.oc.fill(0);
      for (let s = 0; s < 120; s++) { if (s & 0x88) { s += 7; continue; } if (b[s]) tg(this.oc, b[s] >> 3, s); }
      this.stm = stm; this.castle = castle; this.ep = ep; this.hm = hm; this.fullmove = fm; this.ply = 0;
      const h = hashOf(b, stm, castle, ep);
      this.hLo = h[0]; this.hHi = h[1];
      this.recs = [];
    }

    fen() {
      const b = this.b;
      const rows = [];
      for (let r = 0; r < 8; r++) {
        let s = '', e = 0;
        for (let c = 0; c < 8; c++) {
          const p = b[r << 4 | c];
          if (!p) e++; else { if (e) s += e; e = 0; s += PCH[p]; }
        }
        rows.push(e ? s + e : s);
      }
      const cr = this.castle;
      return rows.join('/') + ' ' + (this.stm ? 'b' : 'w') + ' ' +
        ((cr & 1 ? 'K' : '') + (cr & 2 ? 'Q' : '') + (cr & 4 ? 'k' : '') + (cr & 8 ? 'q' : '') || '-') + ' ' +
        (this.ep >= 0 ? name88(this.ep) : '-') + ' ' + this.hm + ' ' + this.fullmove;
    }

    hashFull() { return hashOf(this.b, this.stm, this.castle, this.ep); }

    // ---------------- low-level: generation ----------------
    gen(buf, o, caps) {
      const b = this.b, us = this.stm, cm = us << 3, ep = this.ep, fwd = us ? 16 : -16, oc = this.oc;
      for (let r = 0; r < 8; r++) for (let w = oc[(us << 1) + (r >> 2)] >>> ((r & 3) << 3) & 255; w !== 0; w &= w - 1) {
        const s = r << 4 | LB[w], p = b[s], t = p & 7;
        if (t === 1) {
          const pro = (s >> 4) === (us ? 6 : 1);
          let d = s + fwd;
          if (b[d] === 0) {
            if (pro) {
              const m = s | d << 7;
              buf[o++] = m | Q << 14;
              if (!caps) { buf[o++] = m | R << 14; buf[o++] = m | B << 14; buf[o++] = m | N << 14; }
            } else if (!caps) {
              buf[o++] = s | d << 7;
              if ((s >> 4) === (us ? 1 : 6) && b[d + fwd] === 0) buf[o++] = s | (d + fwd) << 7 | F_DP;
            }
          }
          for (let k = -1; k <= 1; k += 2) {
            d = s + fwd + k;
            if (d & 0x88) continue;
            const c = b[d];
            let m;
            if (c !== 0) { if ((c & 8) === cm) continue; m = s | d << 7 | F_CAP; }
            else if (d === ep) m = s | d << 7 | F_CAP | F_EP;
            else continue;
            if (pro) {
              buf[o++] = m | Q << 14;
              if (!caps) { buf[o++] = m | R << 14; buf[o++] = m | B << 14; buf[o++] = m | N << 14; }
            } else buf[o++] = m;
          }
        } else if (t === 2 || t === 6) {
          const offs = t === 2 ? NOFF : KOFF;
          for (let i = 0; i < 8; i++) {
            const d = s + offs[i];
            if (d & 0x88) continue;
            const c = b[d];
            if (c === 0) { if (!caps) buf[o++] = s | d << 7; }
            else if ((c & 8) !== cm) buf[o++] = s | d << 7 | F_CAP;
          }
          const cr = this.castle >> (us << 1) & 3;
          if (t === 6 && !caps && cr) {
            const r = us ? 0 : 0x70, them = us ^ 1;
            if (s === r + 4 && !attacked(b, s, them)) {
              if ((cr & 1) && b[r + 5] === 0 && b[r + 6] === 0 && !attacked(b, r + 5, them)) buf[o++] = s | (r + 6) << 7 | F_CASTLE;
              if ((cr & 2) && b[r + 3] === 0 && b[r + 2] === 0 && b[r + 1] === 0 && !attacked(b, r + 3, them)) buf[o++] = s | (r + 2) << 7 | F_CASTLE;
            }
          }
        } else {
          const e = t === 4 ? 4 : 8;
          for (let i = t === 3 ? 4 : 0; i < e; i++) {
            const dir = SDIR[i];
            for (let d = s + dir; !(d & 0x88); d += dir) {
              const c = b[d];
              if (c === 0) { if (!caps) buf[o++] = s | d << 7; }
              else { if ((c & 8) !== cm) buf[o++] = s | d << 7 | F_CAP; break; }
            }
          }
        }
      }
      return o;
    }

    // ---------------- low-level: make / unmake ----------------
    _grow() {
      const c = this.cap * 2;
      const g = (A, a) => { const x = new A(c); x.set(a); return x; };
      this.uM = g(Int32Array, this.uM); this.uC = g(Int8Array, this.uC); this.uCr = g(Int8Array, this.uCr);
      this.uEp = g(Int8Array, this.uEp); this.uHm = g(Int32Array, this.uHm);
      this.uHl = g(Int32Array, this.uHl); this.uHh = g(Int32Array, this.uHh);
      this.cap = c;
    }

    make(m, nck) {
      const b = this.b, us = this.stm, them = us ^ 1, n = this.ply;
      if (n === this.cap) this._grow();
      const from = m & 127, to = (m >> 7) & 127, pr = (m >> 14) & 7, p = b[from];
      const safe = nck === 0 && (p & 7) !== 6 && !(m & F_EP); // not in check: such a move is legal unless it uncovers a slider (tested before moving)
      if (safe) {
        const ks = this.ksq[us], s = DS[119 + from - ks];
        if (s !== 0 && DS[119 + to - ks] !== s) {
          let x = ks + s;
          while (x !== from && b[x] === 0) x += s;
          if (x === from) {
            for (x += s; !(x & 0x88) && b[x] === 0; x += s);
            if (!(x & 0x88) && (b[x] === (5 | them << 3) || b[x] === ((s * s === 1 || s * s === 256 ? 4 : 3) | them << 3))) return false;
          }
        }
      }
      let cap = b[to], capSq = to;
      if (m & F_EP) { capSq = to + (us ? -16 : 16); cap = b[capSq]; }
      const ep0 = this.ep, cr0 = this.castle;
      this.uM[n] = m; this.uC[n] = cap; this.uCr[n] = cr0; this.uEp[n] = ep0; this.uHm[n] = this.hm;
      let lo = this.hLo, hi = this.hHi;
      this.uHl[n] = lo; this.uHh[n] = hi;
      if (ep0 >= 0 && epCap(b, ep0, us, this.ksq[us])) { lo ^= EL[ep0 & 7]; hi ^= EH[ep0 & 7]; }
      let k = p << 7 | from;
      lo ^= ZL[k]; hi ^= ZH[k];
      b[from] = 0;
      const oc = this.oc;
      tg(oc, us, from); tg(oc, us, to);
      if (cap) { k = cap << 7 | capSq; lo ^= ZL[k]; hi ^= ZH[k]; b[capSq] = 0; tg(oc, them, capSq); }
      const np = pr ? pr | us << 3 : p;
      b[to] = np; k = np << 7 | to; lo ^= ZL[k]; hi ^= ZH[k];
      if (m & F_CASTLE) {
        const rf = to > from ? to + 1 : to - 2, rt = (from + to) >> 1, rk = 4 | us << 3;
        b[rf] = 0; b[rt] = rk; tg(oc, us, rf); tg(oc, us, rt);
        k = rk << 7 | rf; lo ^= ZL[k]; hi ^= ZH[k];
        k = rk << 7 | rt; lo ^= ZL[k]; hi ^= ZH[k];
      }
      if ((p & 7) === 6) this.ksq[us] = to;
      const cr = cr0 & CR[from] & CR[to];
      if (cr !== cr0) { lo ^= CL[cr0] ^ CL[cr]; hi ^= CH[cr0] ^ CH[cr]; this.castle = cr; }
      let ep = -1;
      if (m & F_DP) {
        ep = (from + to) >> 1;
        if (epCap(b, ep, them, this.ksq[them])) { lo ^= EL[ep & 7]; hi ^= EH[ep & 7]; }
      }
      this.ep = ep;
      this.hm = ((p & 7) === 1 || cap) ? 0 : this.hm + 1;
      this.stm = them;
      if (us) this.fullmove++;
      this.hLo = lo ^ SL; this.hHi = hi ^ SH;
      this.ply = n + 1;
      if (!safe && attacked(b, this.ksq[us], them)) { this.unmake(); return false; }
      return true;
    }

    unmake() {
      const n = --this.ply, b = this.b, m = this.uM[n], us = this.stm ^ 1;
      this.stm = us;
      if (us) this.fullmove--;
      this.castle = this.uCr[n]; this.ep = this.uEp[n]; this.hm = this.uHm[n];
      this.hLo = this.uHl[n]; this.hHi = this.uHh[n];
      if (m === 0) return;
      const from = m & 127, to = (m >> 7) & 127, cap = this.uC[n];
      const p = (m >> 14) & 7 ? 1 | us << 3 : b[to];
      b[from] = p;
      const oc = this.oc, cs = m & F_EP ? to + (us ? -16 : 16) : to;
      tg(oc, us, from); tg(oc, us, to);
      if (m & F_EP) { b[to] = 0; b[cs] = cap; } else b[to] = cap;
      if (cap) tg(oc, us ^ 1, cs);
      if (m & F_CASTLE) { const rf = to > from ? to + 1 : to - 2, rt = (from + to) >> 1; b[rf] = b[rt]; b[rt] = 0; tg(oc, us, rf); tg(oc, us, rt); }
      if ((p & 7) === 6) this.ksq[us] = from;
    }

    makeNull() {
      const b = this.b, us = this.stm, n = this.ply;
      if (n === this.cap) this._grow();
      const ep0 = this.ep;
      this.uM[n] = 0; this.uC[n] = 0; this.uCr[n] = this.castle; this.uEp[n] = ep0; this.uHm[n] = this.hm;
      this.uHl[n] = this.hLo; this.uHh[n] = this.hHi;
      let lo = this.hLo ^ SL, hi = this.hHi ^ SH;
      if (ep0 >= 0 && epCap(b, ep0, us, this.ksq[us])) { lo ^= EL[ep0 & 7]; hi ^= EH[ep0 & 7]; }
      this.hLo = lo; this.hHi = hi;
      this.ep = -1; this.hm++; this.stm = us ^ 1;
      if (us) this.fullmove++;
      this.ply = n + 1;
    }

    unmakeNull() { this.unmake(); }

    // ---------------- low-level: queries ----------------
    isAttacked(s88, byColour) { return attacked(this.b, s88, byColour); }

    inCheck() { return attacked(this.b, this.ksq[this.stm], this.stm ^ 1); }

    hasLegalMove() {
      const buf = this._buf, n = this.gen(buf, MAX_MOVES, false);
      for (let i = MAX_MOVES; i < n; i++) if (this.make(buf[i])) { this.unmake(); return true; }
      return false;
    }

    isLegal(m) {
      const buf = this._buf, n = this.gen(buf, 0, false);
      for (let i = 0; i < n; i++) {
        if (buf[i] === m) { if (!this.make(m)) return false; this.unmake(); return true; }
      }
      return false;
    }

    repCount() {
      const n = this.ply, lim = Math.min(this.hm, n), uM = this.uM, lo = this.hLo, hi = this.hHi;
      let c = 0;
      for (let k = 2; k <= lim; k += 2) {
        const i = n - k;
        if (uM[i] === 0 || uM[i + 1] === 0) break; // do not look across a null move
        if (this.uHl[i] === lo && this.uHh[i] === hi) c++;
      }
      return c;
    }

    isRepetition() { return this.repCount() > 0; }

    insufficient() {
      const b = this.b;
      let nn = 0, nb = 0, bc = 0;
      for (let s = 0; s < 120; s++) {
        if (s & 0x88) { s += 7; continue; }
        const t = b[s] & 7;
        if (t === 0 || t === 6) continue;
        if (t === 2) nn++;
        else if (t === 3) { nb++; bc |= 1 << (((s >> 4) + s) & 1); }
        else return false; // pawn, rook or queen
      }
      return nn + nb <= 1 || (nn === 0 && bc !== 3);
    }

    perft(depth) { return depth < 1 ? 1 : this._pf(depth, new Int32Array(MAX_MOVES * (depth + 1)), 0); }

    _pf(d, buf, o) {
      const e = this.gen(buf, o, false);
      let c = 0;
      for (let i = o; i < e; i++) {
        if (!this.make(buf[i])) continue;
        c += d === 1 ? 1 : this._pf(d - 1, buf, o + MAX_MOVES);
        this.unmake();
      }
      return c;
    }

    // ---------------- high-level contract API ----------------
    pieceAt(sq) { return PSTR[this.b[S88[sq]]] || null; }

    kingSquare(c) { return S64[this.ksq[c === 'b' ? 1 : 0]]; }

    legalMoves() {
      const buf = this._buf, n = this.gen(buf, 0, false), out = [];
      for (let i = 0; i < n; i++) { const m = buf[i]; if (this.make(m)) { this.unmake(); out.push(m); } }
      return out;
    }

    legalMovesFrom(sq) {
      const f = S88[sq];
      return this.legalMoves().filter(m => (m & 127) === f);
    }

    findMove(from, to, promo) {
      if (!(from >= 0 && from < 64 && to >= 0 && to < 64)) return 0;
      const f = S88[from | 0], t = S88[to | 0];
      const pt = promo ? PROMO.indexOf(String(promo).toLowerCase()) : Q;
      const buf = this._buf, n = this.gen(buf, 0, false);
      for (let i = 0; i < n; i++) {
        const m = buf[i], mp = (m >> 14) & 7;
        if ((m & 127) !== f || ((m >> 7) & 127) !== t || (mp && mp !== pt)) continue;
        if (this.make(m)) { this.unmake(); return m; }
      }
      return 0;
    }

    san(m) {
      const b = this.b, from = m & 127, to = (m >> 7) & 127, p = b[from], t = p & 7;
      let s;
      if (m & F_CASTLE) s = to > from ? 'O-O' : 'O-O-O';
      else if (t === 1) {
        s = (m & F_CAP ? FILES[from & 7] + 'x' : '') + name88(to);
        if ((m >> 14) & 7) s += '=' + 'NBRQ'[((m >> 14) & 7) - 2];
      } else {
        s = 'PNBRQK'[t - 1];
        const buf = this._buf, n = this.gen(buf, 0, false);
        let amb = false, sf = false, sr = false;
        for (let i = 0; i < n; i++) {
          const o = buf[i], of = o & 127;
          if (o === m || ((o >> 7) & 127) !== to || b[of] !== p || !this.make(o)) continue;
          this.unmake();
          amb = true;
          if ((of & 7) === (from & 7)) sf = true;
          if ((of >> 4) === (from >> 4)) sr = true;
        }
        if (amb) s += !sf ? FILES[from & 7] : !sr ? 8 - (from >> 4) : name88(from);
        s += (m & F_CAP ? 'x' : '') + name88(to);
      }
      if (!this.make(m)) throw new Error('Illegal move');
      if (this.inCheck()) s += this.hasLegalMove() ? '+' : '#';
      this.unmake();
      return s;
    }

    play(m) {
      if (!this.isLegal(m)) throw new Error('Illegal move: ' + m);
      const b = this.b, from = m & 127, to = (m >> 7) & 127, ep = (m & F_EP) !== 0;
      const capSq = ep ? to + (this.stm ? -16 : 16) : (m & F_CAP) ? to : -1;
      const rec = {
        move: m, uci: moveToUci(m), san: this.san(m), from: S64[from], to: S64[to], piece: PSTR[b[from]],
        captured: capSq >= 0 ? PSTR[b[capSq]] : null, capSq: capSq >= 0 ? S64[capSq] : -1,
        promo: PROMO[(m >> 14) & 7], castle: m & F_CASTLE ? (to > from ? 'K' : 'Q') : '', enPassant: ep
      };
      this.make(m);
      this.recs.push(rec);
      return rec;
    }

    playUci(u) {
      const x = /^([a-h][1-8])([a-h][1-8])([qrbnQRBN])?$/.exec(typeof u === 'string' ? u.trim() : '');
      if (!x) return null;
      const m = this.findMove(sqIndex(x[1]), sqIndex(x[2]), x[3]);
      if (!m || (x[3] && !((m >> 14) & 7))) return null;
      return this.play(m);
    }

    undo() {
      if (!this.recs.length) return null;
      this.unmake();
      return this.recs.pop();
    }

    history() { return this.recs.slice(); }

    status() {
      const end = (result, reason) => ({ over: true, result, reason });
      if (!this.hasLegalMove()) return this.inCheck() ? end(this.stm ? '1-0' : '0-1', 'checkmate') : end('1/2-1/2', 'stalemate');
      if (this.insufficient()) return end('1/2-1/2', 'insufficient');
      if (this.hm >= 100) return end('1/2-1/2', 'fiftymove');
      if (this.repCount() >= 2) return end('1/2-1/2', 'repetition');
      return { over: false, result: '*', reason: '' };
    }
  }

  return {
    START_FEN, Game, sqName, sqIndex, moveFrom, moveTo, movePromo, moveToUci,
    // low-level constants / tables for the search (see header)
    P, N, B, R, Q, K, F_EP, F_CASTLE, F_DP, F_CAP, MAX_MOVES, S88, S64, name88, ZL, ZH, DS
  };
});
