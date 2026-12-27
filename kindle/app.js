/* Kindle chess UI + controller. Hand-written ES5 (no const/let/arrows/classList/dataset/closest/bind/Object.keys/...).
 * Uses only: Chess (engine, public API), KindleAI.think(req) (synchronous), KPIECES (PNG data URIs).
 * Self-starting; sets window.KindleChessLoaded = true once the UI is built. Contract: KINDLE.md. */
(function () {
  'use strict';
  var C = window.Chess, KP = window.KPIECES || {}, doc = document, KEY = 'chess.k1';
  var TIERS = ['Beginner', 'Novice', 'Intermediate', 'Advanced', 'Expert'];
  var VAL = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 }, NAME = { w: 'White', b: 'Black' };
  var BORDER = 2, PAD = 4, GAP = 6, THINK_DELAY = 80, MIN_BOT = 450;
  // Game-screen sizes (px). Kept small on purpose so the board gets the room: the board takes whatever height is left over.
  var VGAP = 3,     // vertical gap between stacked rows
      PADY = 2,     // top / bottom page margin (the side margin stays PAD)
      SHP = 28, SHL = 26,   // player strips (portrait / landscape)
      STH = 38,     // status line (also holds the Live / Retry button)
      CTH = 42,     // New game / Flip / Undo / Resign
      NVH = 40;     // review row: previous / next + move labels

  /* ---------- state ---------- */
  var G = null, ses = null, F = false, sel = -1, tg = {}, over = null, res = '', msg = '', cfg, rc = 0, rt = 0;
  var vw = -1, V = null;          // vw: ply being reviewed (-1 = live); V: Chess.Game replayed to that ply
  var B = null, qid = 0, pend = null, ws = 0, lastThink = null;
  var W = 0, H = 0, Q = 40, L = null;  // viewport, square size, current geometry
  var pc = null;                  // new-game panel working copy of the settings

  /* ---------- small helpers ---------- */
  function $(id) { return doc.getElementById(id); }
  function now() { return new Date().getTime(); }
  function tier(l) { return TIERS[(l - 1) >> 2]; }
  function el(tag, cls, parent, id) {
    var e = doc.createElement(tag);
    if (cls) { e.className = cls; e._c = cls; }
    if (id) e.id = id;
    if (parent) parent.appendChild(e);
    return e;
  }
  function setText(e, s) {
    if (e._t === s) return;
    e._t = s;
    if (e.firstChild) e.firstChild.nodeValue = s; else e.appendChild(doc.createTextNode(s));
  }
  function setCls(e, c) { if (e._c !== c) { e._c = c; e.className = c; } }
  function show(e, v) { v = !!v; if (e._v !== v) { e._v = v; e.style.display = v ? 'block' : 'none'; } }
  function box(e, l, t, w, h) {
    var k = l + ',' + t + ',' + w + ',' + h;
    if (e._k === k) return;
    e._k = k;
    var s = e.style;
    s.left = l + 'px'; s.top = t + 'px'; s.width = w + 'px'; s.height = h + 'px';
  }
  function radius(e, r) { e.style.WebkitBorderRadius = r + 'px'; e.style.borderRadius = r + 'px'; }
  function uciList() { var h = G.history(), o = [], i; for (i = 0; i < h.length; i++) o.push(h[i].uci); return o; }
  function nodeOf(e, cls) { // nearest ancestor-or-self whose className contains cls
    while (e && e !== doc) {
      if (e.className && (' ' + e.className + ' ').indexOf(' ' + cls + ' ') >= 0) return e;
      e = e.parentNode;
    }
    return null;
  }
  function onTap(e, fn) { e.onclick = function (ev) { ev = ev || window.event; fn(ev, e); }; }

  /* ---------- storage ---------- */
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ s: cfg, g: ses && { f: G.startFen, m: uciList(), o: F ? 1 : 0, mo: ses.mode,
        sd: ses.side, lv: ses.level, af: ses.af ? 1 : 0, rs: res } }));
    } catch (e) { /* silent */ }
  }

  /* ---------- DOM (built once) ---------- */
  var root, bd, sqEl = [], imgEl = [], hEl = [], mEl = [], cp = [], cm = [], fileLab = [], rankLab = [];
  var pt, pb, st, stt, stb, bNew, bFlip, bUndo, bRes, bPrev, bNext, slots = [], pm, pmB = [], pmI = [], kp, P = {};
  var MAXSLOTS = 12;

  function arrow(btn, dir) { el('span', dir, btn); }
  function mkBtn(label, parent, id, extra) {
    var b = el('button', 'b' + (extra ? ' ' + extra : ''), parent, id);
    b.type = 'button'; b._x = extra ? ' ' + extra : ''; if (label) setText(b, label); return b;
  }
  function setBtn(b, text, on, off) {
    if (text !== null && text !== undefined) setText(b, text);
    setCls(b, 'b' + b._x + (on ? ' on' : '') + (off ? ' off' : ''));
    off = !!off; if (b._d !== off) { b._d = off; b.disabled = off; }
  }

  function mkStrip(id) {
    var e = el('div', 'pl', root, id);
    e._dot = el('span', 'dot', e); e._nm = el('span', 'nm', e); e._cp = el('span', 'cps hide', e); e._df = el('span', 'df hide', e);
    return e;
  }

  function build() {
    root = $('k');
    while (root.firstChild) root.removeChild(root.firstChild);
    var s, i, q, c;
    pt = mkStrip('k-pt'); pb = mkStrip('k-pb');
    bd = el('div', 'bd', root, 'k-board');
    for (s = 0; s < 64; s++) {
      q = el('div', 'q ' + ((((s & 7) + (s >> 3)) & 1) ? 'dk' : 'lt'), bd, 'q-' + C.sqName(s));
      sqEl[s] = q;
      mEl[s] = el('div', '', q); mEl[s].style.display = 'none';
      c = el('img', '', q); c.alt = ''; c.style.display = 'none'; imgEl[s] = c;
      hEl[s] = el('div', 'h', q);
      cp[s] = ''; cm[s] = '';
    }
    for (i = 0; i < 8; i++) {
      fileLab[i] = el('span', 'cd cf'); setText(fileLab[i], 'abcdefgh'.charAt(i));
      rankLab[i] = el('span', 'cd cr'); setText(rankLab[i], String(8 - i));
    }
    onTap(bd, onBoard);
    st = el('div', 'st', root, 'k-st');
    stt = el('div', 'vcc', el('div', 'vc', st));
    stb = mkBtn('Live', st, 'k-sb', 'g');
    onTap(stb, function () { if (stb._a === 'live') view(1e9); else if (stb._a === 'retry') { msg = ''; bot(); renderInfo(); } });
    bNew = mkBtn('New game', root, 'k-new', 'g'); onTap(bNew, function () { openPanel(); });
    bFlip = mkBtn('Flip', root, 'k-flip', 'g'); onTap(bFlip, function () { flip(); });
    bUndo = mkBtn('Undo', root, 'k-undo', 'g'); onTap(bUndo, undo);
    bRes = mkBtn('Resign', root, 'k-resign', 'g'); onTap(bRes, function () { if (over) rematch(); else resign(); });
    bPrev = mkBtn('', root, 'k-prev', 'g'); arrow(bPrev, 'tl'); onTap(bPrev, function () { step(-1); });
    bNext = mkBtn('', root, 'k-next', 'g'); arrow(bNext, 'tr'); onTap(bNext, function () { step(1); });
    bPrev.setAttribute('aria-label', 'Previous move'); bNext.setAttribute('aria-label', 'Next move');
    for (i = 0; i < MAXSLOTS; i++) {
      c = el('div', 'lb em', root, 'k-lb' + i); c.setAttribute('data-p', '0'); c._p = 0; slots[i] = c;
      onTap(c, function (ev, me) { var p = parseInt(me.getAttribute('data-p'), 10); if (p > 0) view(p); });
    }
    // promotion row (over the board)
    pm = el('div', 'pm', root, 'k-promo');
    for (i = 0; i < 4; i++) {
      pmB[i] = mkBtn('', pm, 'k-pm-' + 'qrbn'.charAt(i)); pmB[i].setAttribute('data-p', 'qrbn'.charAt(i));
      pmI[i] = el('img', '', pmB[i]); pmI[i].alt = '';
      onTap(pmB[i], function (ev, me) { pickPromo(me.getAttribute('data-p')); });
    }
    pm.style.display = 'none';
    buildPanel();
  }

  function buildPanel() {
    kp = el('div', 'kp', root, 'k-panel');
    P.title = el('div', 'pt2', kp); setText(P.title, 'New game');
    P.l1 = el('div', 'pl2', kp); setText(P.l1, 'Opponent');
    P.l2 = el('div', 'pl2', kp); setText(P.l2, 'You play');
    P.l3 = el('div', 'pl2', kp); setText(P.l3, 'Computer strength');
    P.l4 = el('div', 'pl2', kp); setText(P.l4, 'Board');
    P.mBot = mkBtn('vs Computer', kp, 'k-mode-bot'); P.mTwo = mkBtn('Two players', kp, 'k-mode-two');
    P.sW = mkBtn('White', kp, 'k-side-w'); P.sB = mkBtn('Black', kp, 'k-side-b'); P.sR = mkBtn('Random', kp, 'k-side-r');
    P.lm = mkBtn('-', kp, 'k-lvm', 'big'); P.lp = mkBtn('+', kp, 'k-lvp', 'big');
    P.lt = el('div', 'lvt', kp, 'k-lvt');
    P.af = mkBtn('', kp, 'k-af');
    P.go = mkBtn('Start game', kp, 'k-start'); P.no = mkBtn('Cancel', kp, 'k-cancel');
    onTap(P.mBot, function () { pc.mode = 'bot'; renderPanel(); });
    onTap(P.mTwo, function () { pc.mode = 'two'; renderPanel(); });
    onTap(P.sW, function () { pc.col = 'w'; renderPanel(); });
    onTap(P.sB, function () { pc.col = 'b'; renderPanel(); });
    onTap(P.sR, function () { pc.col = 'r'; renderPanel(); });
    onTap(P.lm, function () { if (pc.lv > 1) { pc.lv--; renderPanel(); } });
    onTap(P.lp, function () { if (pc.lv < 20) { pc.lv++; renderPanel(); } });
    onTap(P.af, function () { pc.af = pc.af ? 0 : 1; renderPanel(); });
    onTap(P.no, function () { show(kp, false); });
    onTap(P.go, startFromPanel);
    kp.style.display = 'none';
  }

  /* ---------- geometry / layout ---------- */
  function dims() {
    var w = window.innerWidth, h = window.innerHeight, de = doc.documentElement;
    if (!w || !h) { w = de && de.clientWidth; h = de && de.clientHeight; }
    if (!w || !h) { w = window.screen && screen.width; h = window.screen && screen.height; }
    return [w || 600, h || 800];
  }
  function xy(s) { return F ? [7 - (s & 7), 7 - (s >> 3)] : [s & 7, s >> 3]; }

  function geometry() {
    var g = { land: W > H * 1.1 }, bw, y, sh, fixed, qw, cw;
    if (!g.land) {
      sh = SHP;
      fixed = 2 * PADY + 2 * sh + STH + CTH + NVH + 5 * VGAP + 2 * BORDER;
      Q = Math.min(Math.floor((H - fixed) / 8), Math.floor((W - 2 * PAD - 2 * BORDER) / 8));
      Q = Math.max(Q, 24); bw = 8 * Q + 2 * BORDER;
      g.bx = Math.floor((W - bw) / 2); g.bw = bw; g.sh = sh;
      y = PADY;
      g.pt = [g.bx, y, bw, sh]; y += sh + VGAP;
      g.by = y; y += bw + VGAP;
      g.pb = [g.bx, y, bw, sh]; y += sh + VGAP;
      cw = W - 2 * PAD;
      g.st = [PAD, y, cw, STH]; y += STH + VGAP;
      qw = Math.floor((cw - 3 * GAP) / 4);
      g.ctl = []; for (var i = 0; i < 4; i++) g.ctl.push([PAD + i * (qw + GAP), y, qw, CTH]);
      y += CTH + VGAP;
      g.nav = [[PAD, y, 64, NVH], [W - PAD - 64, y, 64, NVH]];
      g.cols = 5; g.rows = 1;
      var sw = Math.floor((cw - 128 - 2 * GAP - (g.cols - 1) * 2) / g.cols);
      g.slots = []; for (i = 0; i < g.cols; i++) g.slots.push([PAD + 64 + GAP + i * (sw + 2), y, sw, NVH]);
      g.content = y + NVH + PADY;
    } else {
      sh = SHL;
      fixed = 2 * PADY + 2 * sh + 2 * VGAP + 2 * BORDER;
      Q = Math.min(Math.floor((H - fixed) / 8), Math.floor((W - 2 * PAD - GAP * 2 - 2 * BORDER - 230) / 8));
      Q = Math.max(Q, 24); bw = 8 * Q + 2 * BORDER;
      g.bx = PAD; g.bw = bw; g.sh = sh;
      y = PADY;
      g.pt = [g.bx, y, bw, sh]; y += sh + VGAP;
      g.by = y; y += bw + VGAP;
      g.pb = [g.bx, y, bw, sh];
      var px = g.bx + bw + 12, pw = W - px - PAD, y2 = PADY, hw = Math.floor((pw - GAP) / 2);
      g.st = [px, y2, pw, STH]; y2 += STH + VGAP;
      g.ctl = [[px, y2, hw, CTH], [px + hw + GAP, y2, pw - hw - GAP, CTH], [px, y2 + CTH + VGAP, hw, CTH],
        [px + hw + GAP, y2 + CTH + VGAP, pw - hw - GAP, CTH]];
      y2 += 2 * CTH + 2 * VGAP;
      g.nav = [[px, y2, hw, NVH], [px + hw + GAP, y2, pw - hw - GAP, NVH]]; y2 += NVH + VGAP;
      g.cols = 2; g.rows = Math.max(1, Math.min(MAXSLOTS / 2, Math.floor((H - y2 - PADY + VGAP) / (NVH + VGAP))));
      g.slots = [];
      for (var r = 0; r < g.rows; r++) {
        g.slots.push([px, y2 + r * (NVH + VGAP), hw, NVH]);
        g.slots.push([px + hw + GAP, y2 + r * (NVH + VGAP), pw - hw - GAP, NVH]);
      }
      g.content = Math.max(y + sh + PADY, y2 + g.rows * (NVH + VGAP));
    }
    g.content = Math.min(g.content, H);
    return g;
  }

  function layout() {
    var d = dims(), i, r;
    W = d[0]; H = d[1];
    L = geometry();
    box(root, 0, 0, W, L.content);
    box(pt, L.pt[0], L.pt[1], L.pt[2], L.pt[3]); box(pb, L.pb[0], L.pb[1], L.pb[2], L.pb[3]);
    pt.style.lineHeight = pb.style.lineHeight = L.sh + 'px';
    box(bd, L.bx, L.by, L.bw, L.bw);
    placeSquares();
    r = L.st; box(st, r[0], r[1], r[2], r[3]);
    box(stb, r[2] - 100, 0, 100, STH);
    var cb = [bNew, bFlip, bUndo, bRes];
    for (i = 0; i < 4; i++) box(cb[i], L.ctl[i][0], L.ctl[i][1], L.ctl[i][2], L.ctl[i][3]);
    box(bPrev, L.nav[0][0], L.nav[0][1], L.nav[0][2], L.nav[0][3]);
    box(bNext, L.nav[1][0], L.nav[1][1], L.nav[1][2], L.nav[1][3]);
    for (i = 0; i < MAXSLOTS; i++) {
      if (i < L.slots.length) { box(slots[i], L.slots[i][0], L.slots[i][1], L.slots[i][2], L.slots[i][3]); show(slots[i], true); }
      else show(slots[i], false);
    }
    box(kp, 0, 0, W, H);
    layoutPanel();
    if (pend) layoutPromo();
    for (i = 0; i < 64; i++) { cm[i] = ''; show(mEl[i], false); }   // markers were sized for the old square size: redraw them
    renderAll();
    dbgInfo();
  }

  function placeSquares() {
    var s, c, i, e;
    for (s = 0; s < 64; s++) { c = xy(s); box(sqEl[s], c[0] * Q, c[1] * Q, Q, Q); box(imgEl[s], 0, 0, Q, Q); }
    var lf = Math.max(12, Math.min(16, Math.floor(Q / 4)));
    for (i = 0; i < 8; i++) {
      e = fileLab[i]; setText(e, 'abcdefgh'.charAt(F ? 7 - i : i)); sqAt2(e, i, 7); e.style.fontSize = lf + 'px'; e.style.lineHeight = lf + 'px';
      e = rankLab[i]; setText(e, String(F ? i + 1 : 8 - i)); sqAt2(e, 0, i); e.style.fontSize = lf + 'px'; e.style.lineHeight = lf + 'px';
    }
  }
  function sqAt2(label, col, row) { // put a coordinate label into the square shown at screen (col,row), under the marker/piece
    var s = F ? (7 - row) * 8 + (7 - col) : row * 8 + col, q = sqEl[s];
    if (label.parentNode !== q) q.insertBefore(label, q.firstChild);
  }

  function layoutPromo() {
    var bsz = Math.max(56, Math.min(88, Math.round(Q * 1.3))), w = 4 * bsz + 5 * GAP + 8, h = bsz + 2 * GAP + 8, i;
    box(pm, L.bx + Math.floor((L.bw - w) / 2), L.by + Math.floor((L.bw - h) / 2), w, h);
    for (i = 0; i < 4; i++) { box(pmB[i], GAP + i * (bsz + GAP), GAP, bsz, bsz); box(pmI[i], 0, 0, bsz - 6, bsz - 6); }
  }

  function layoutPanel() {
    var cw = Math.min(W - 2 * PAD - 8, 560), x0 = Math.floor((W - cw) / 2), y = Math.max(PAD, Math.min(110, Math.floor((H - 420) / 3))), hw, tw;
    box(P.title, x0, y, cw, 40); y += 44;
    box(P.l1, x0, y, cw, 24); y += 24;
    hw = Math.floor((cw - GAP) / 2); box(P.mBot, x0, y, hw, 64); box(P.mTwo, x0 + hw + GAP, y, cw - hw - GAP, 64); y += 64 + 10;
    box(P.l2, x0, y, cw, 24); box(P.l4, x0, y, cw, 24); y += 24;
    tw = Math.floor((cw - 2 * GAP) / 3);
    box(P.sW, x0, y, tw, 64); box(P.sB, x0 + tw + GAP, y, tw, 64); box(P.sR, x0 + 2 * (tw + GAP), y, cw - 2 * (tw + GAP), 64);
    box(P.af, x0, y, cw, 64); y += 64 + 10;
    box(P.l3, x0, y, cw, 24); y += 24;
    box(P.lm, x0, y, 80, 64); box(P.lp, x0 + cw - 80, y, 80, 64); box(P.lt, x0 + 80, y, cw - 160, 64); y += 64 + 16;
    box(P.no, x0, y, hw, 72);
    if (ses) box(P.go, x0 + hw + GAP, y, cw - hw - GAP, 72); else box(P.go, x0, y, cw, 72);
  }

  /* ---------- rendering (diff against what is on screen) ---------- */
  function renderBoard() {
    var g = V || G, h = g.history(), last = h.length ? h[h.length - 1] : null, ks = g.inCheck() ? g.kingSquare(g.turn) : -1;
    var s, p, o, k, live = vw < 0, isP = false;
    if (sel >= 0 && live) { p = G.pieceAt(sel); isP = !!p && p.charAt(1) === 'P'; }
    for (s = 0; s < 64; s++) {
      p = g.pieceAt(s) || '';
      if (p !== cp[s]) {
        cp[s] = p;
        if (p) { imgEl[s].src = KP[p] || ''; show(imgEl[s], true); } else show(imgEl[s], false);
      }
      o = (live && s === sel) ? 'h hs' : (s === ks) ? 'h hk' : (last && (s === last.from || s === last.to)) ? 'h hl' : 'h';
      setCls(hEl[s], o);
      k = '';
      if (live && sel >= 0 && tg[s]) k = (cp[s] || (isP && (s & 7) !== (sel & 7))) ? 'r' : 'd';
      if (k !== cm[s]) { cm[s] = k; marker(s, k); }
    }
  }
  function marker(s, k) {
    var m = mEl[s], d;
    if (!k) { show(m, false); return; }
    if (k === 'd') { d = Math.round(Q * 0.3); setCls(m, 'm md'); m.style.left = m.style.top = Math.floor((Q - d) / 2) + 'px'; m.style.width = m.style.height = d + 'px'; radius(m, Math.ceil(d / 2)); }
    else { d = Q - 6; setCls(m, 'm mr'); m.style.left = m.style.top = '3px'; m.style.width = m.style.height = d + 'px'; radius(m, Math.ceil(d / 2)); }
    show(m, true);
  }

  function title() {
    var w = over.result, c;
    if (w === '1/2-1/2') return 'Draw';
    c = w === '1-0' ? 'w' : 'b';
    return ses.mode === 'bot' ? (c === ses.side ? 'You win!' : 'You lose') : NAME[c] + ' wins';
  }
  function why() {
    var r = over.reason;
    return r === 'resignation' ? NAME[res] + ' resigned' : { checkmate: 'Checkmate', stalemate: 'Stalemate', insufficient: 'Insufficient material',
      fiftymove: 'Fifty-move rule', repetition: 'Threefold repetition' }[r];
  }
  function fin() {
    var r = G.status();
    if (!r.over && res) r = { over: true, result: res === 'w' ? '0-1' : '1-0', reason: 'resignation' };
    return r.over ? r : null;
  }
  function canUndo() {
    var h, i;
    if (!ses) return false;
    h = G.history();
    if (ses.mode === 'two') return h.length > 0;
    for (i = 0; i < h.length; i++) if (h[i].piece.charAt(0) === ses.side) return true;
    return false;
  }

  function renderStrip(e, c) {   // only touches what changed: turn dot, name, captured pieces (rebuilt only when the list changes), material
    var g = V || G, h = g.history(), caps = [], m = { w: 0, b: 0 }, i, s, p, d, nm, on, key, html = '', bot = ses && ses.mode === 'bot';
    for (i = 0; i < h.length; i++) if (h[i].captured && h[i].piece.charAt(0) === c) caps.push(h[i].captured);
    for (s = 0; s < 64; s++) { p = g.pieceAt(s); if (p) m[p.charAt(0)] += VAL[p.charAt(1)]; }
    caps.sort(function (a, b) { return (VAL[b.charAt(1)] - VAL[a.charAt(1)]) || (a < b ? -1 : a > b ? 1 : 0); });
    d = m[c] - m[c === 'w' ? 'b' : 'w'];
    nm = !ses ? NAME[c] : bot ? (c === ses.side ? 'You (' + NAME[c] + ')' : 'Computer \u00b7 Lv ' + ses.level) : NAME[c];
    on = !!ses && !over && vw < 0 && G.turn === c;
    setCls(e._dot, on ? 'dot on' : 'dot'); setCls(e._nm, on ? 'nm on' : 'nm'); setText(e._nm, nm);
    key = caps.join(',');
    if (e._caps !== key) {
      e._caps = key;
      for (i = 0; i < caps.length; i++) html += '<img alt="" src="' + (KP[caps[i]] || '') + '">';
      e._cp.innerHTML = html; setCls(e._cp, caps.length ? 'cps' : 'cps hide');
    }
    setCls(e._df, d > 0 ? 'df' : 'df hide'); setText(e._df, d > 0 ? '+' + d : '');
  }

  function renderInfo() {
    var h = G.history(), n = h.length, cur = vw < 0 ? n : vw, text, act = '', bl = '', i;
    renderStrip(pt, F ? 'w' : 'b'); renderStrip(pb, F ? 'b' : 'w');
    // status
    if (vw >= 0) { text = vw ? 'Viewing ' + ((vw + 1) >> 1) + (vw & 1 ? '. ' : '... ') + h[vw - 1].san : 'Start position'; act = 'live'; bl = 'Live'; }
    else if (!ses) text = 'Start a new game';
    else if (over) text = title() + ' \u2014 ' + why();
    else if (rc) text = ses.mode === 'bot' ? 'Resign this game? Tap Confirm.' : NAME[G.turn] + ' resigns? Tap Confirm.';
    else if (msg) { text = msg; if (ses.mode === 'bot' && G.turn !== ses.side && !B) { act = 'retry'; bl = 'Retry'; } }
    else if (B) text = 'Computer is thinking\u2026';
    else text = (ses.mode === 'bot' ? 'Your move' : NAME[G.turn] + ' to move') + (G.inCheck() ? ' \u2014 check!' : '');
    setText(stt, text);
    stb._a = act; show(stb, !!act); if (bl) setText(stb, bl);
    box(stt.parentNode, 0, 0, L.st[2] - (act ? 108 : 0), STH);
    // controls
    setBtn(bNew, null, false, false);
    setBtn(bFlip, null, false, false);
    setBtn(bUndo, null, false, !canUndo());
    setBtn(bRes, over ? 'Rematch' : rc ? 'Confirm' : 'Resign', !!rc && !over, !ses);
    setBtn(bPrev, null, false, !cur);
    setBtn(bNext, null, false, vw < 0);
    // move list window (labels are tappable; the viewed ply is inverted)
    var cap = L.slots.length;
    if (vw < 0) { ws = n - cap; if (ws < 0) ws = 0; if (L.cols === 2 && (ws & 1)) ws++; }   // grid: rows are move pairs
    else if (cur - 1 < ws || cur - 1 >= ws + cap) {
      ws = Math.max(0, Math.min(Math.max(0, n - cap), cur - 1 - (cap >> 1))); if (L.cols === 2) ws -= ws & 1;
    }
    for (i = 0; i < MAXSLOTS; i++) {
      var idx = ws + i, ply = 0, t = '', e = slots[i];
      if (i < cap && idx < n) { ply = idx + 1; t = ((idx & 1) === 0 ? ((idx >> 1) + 1) + '.' : i === 0 ? ((idx >> 1) + 1) + '\u2026' : '') + h[idx].san; }
      setText(e, t);
      if (e._p !== ply) { e._p = ply; e.setAttribute('data-p', String(ply)); }
      setCls(e, 'lb' + (ply ? '' : ' em') + (ply && ply === cur ? ' cu' : ''));
    }
  }
  function renderAll() { if (!G || !L) return; renderBoard(); renderInfo(); }

  /* ---------- new-game panel ---------- */
  function openPanel() {
    pc = { mode: cfg.mode, col: cfg.col, lv: cfg.lv, af: cfg.af };
    layoutPanel(); renderPanel(); show(kp, true);
  }
  function renderPanel() {
    var two = pc.mode === 'two';
    setBtn(P.mBot, null, !two, false); setBtn(P.mTwo, null, two, false);
    setBtn(P.sW, null, pc.col === 'w', false); setBtn(P.sB, null, pc.col === 'b', false); setBtn(P.sR, null, pc.col === 'r', false);
    show(P.sW, !two); show(P.sB, !two); show(P.sR, !two); show(P.l2, !two);
    show(P.lm, !two); show(P.lp, !two); show(P.lt, !two); show(P.l3, !two);
    show(P.af, two); show(P.l4, two);
    setBtn(P.lm, null, false, pc.lv <= 1); setBtn(P.lp, null, false, pc.lv >= 20);
    setText(P.lt, 'Level ' + pc.lv + ' \u00b7 ' + tier(pc.lv));
    setBtn(P.af, 'Auto-flip after each move: ' + (pc.af ? 'ON' : 'OFF'), !!pc.af, false);
    setBtn(P.go, null, true, false);
    show(P.no, !!ses);
  }
  function startFromPanel() {
    cfg = { mode: pc.mode, col: pc.col, lv: pc.lv, af: pc.af };
    show(kp, false);
    start({ mode: cfg.mode, side: cfg.col === 'r' ? 'wb'.charAt(Math.random() * 2 | 0) : cfg.col, level: cfg.lv, af: !!cfg.af && cfg.mode === 'two' });
  }

  /* ---------- game control ---------- */
  function cancel() { B = null; }
  function start(o) {
    cancel(); clearTimeout(rt);
    G = new C.Game(); ses = o; res = ''; over = null; msg = ''; rc = 0; F = o.mode === 'bot' && o.side === 'b';
    sel = -1; tg = {}; pend = null; vw = -1; V = null; ws = 0; closePromo();
    placeSquares(); renderAll(); save(); bot();
  }
  function after() {
    sel = -1; tg = {}; msg = ''; rc = 0; clearTimeout(rt); over = fin();
    if (!over && ses.mode === 'two' && ses.af && F !== (G.turn === 'b')) { F = G.turn === 'b'; placeSquares(); }
    renderAll(); save();
    if (!over) bot();
  }
  function play(m) { G.play(m); after(); }
  function tryMove(a, b) {
    var m = G.findMove(a, b);
    if (!m) return 0;
    if (C.movePromo(m)) { pend = { a: a, b: b }; showPromo(); return 0; }
    play(m); return 1;
  }
  function select(s) {
    var l, i;
    sel = s; tg = {};
    if (s >= 0) { l = G.legalMovesFrom(s); for (i = 0; i < l.length; i++) tg[C.moveTo(l[i])] = 1; }
    renderBoard();
  }
  function can() { return ses && vw < 0 && !over && !B && !pend && (ses.mode === 'two' || G.turn === ses.side); }

  function showPromo() {
    var c = G.turn, i, t = 'QRBN';
    for (i = 0; i < 4; i++) { var k = c + t.charAt(i); pmI[i].src = KP[k] || ''; }
    layoutPromo(); pm.style.display = 'block';
  }
  function closePromo() { pend = null; pm.style.display = 'none'; }
  function pickPromo(p) {
    var a = pend; closePromo();
    if (a) { var m = G.findMove(a.a, a.b, p); if (m) play(m); else renderAll(); }
  }

  // click -> square index (screen position of the tap minus the board's rect), -1 if outside
  function squareFromEvent(ev) {
    var r, x, y, c, n, t, o, ox = 0, oy = 0;
    if (typeof ev.clientX === 'number' && bd.getBoundingClientRect) {
      r = bd.getBoundingClientRect(); x = ev.clientX - r.left - BORDER; y = ev.clientY - r.top - BORDER;
    } else if (typeof ev.pageX === 'number') {
      o = bd; while (o) { ox += o.offsetLeft || 0; oy += o.offsetTop || 0; o = o.offsetParent; }
      x = ev.pageX - ox - BORDER; y = ev.pageY - oy - BORDER;
    } else if (typeof ev.offsetX === 'number') {
      x = ev.offsetX; y = ev.offsetY;
      t = ev.target || ev.srcElement; o = nodeOf(t, 'q');
      if (o && o !== t) { x += o.offsetLeft; y += o.offsetTop; }
    } else return -1;
    c = Math.floor(x / Q); n = Math.floor(y / Q);
    if (!(c >= 0 && c < 8 && n >= 0 && n < 8)) return -1;
    return F ? (7 - n) * 8 + (7 - c) : n * 8 + c;
  }
  function onBoard(ev) {
    var s = squareFromEvent(ev), p;
    if (pend) { closePromo(); select(-1); renderAll(); return; }
    if (s < 0 || !can()) return;
    p = G.pieceAt(s);
    if (sel >= 0 && tg[s]) { tryMove(sel, s); return; }
    if (p && p.charAt(0) === G.turn) { select(s === sel ? -1 : s); }
    else select(-1);
  }

  function flip() { F = !F; closePromo(); placeSquares(); renderAll(); save(); }

  // ---- review (read-only; the live game keeps going underneath) ----
  function view(k) {
    var h = G.history(), n = h.length, cur = vw < 0 ? n : vw, i;
    k = Math.max(0, Math.min(n, k));
    if (k === cur) return;
    closePromo(); sel = -1; tg = {};
    if (k === n) { vw = -1; V = null; }
    else { vw = k; V = new C.Game(G.startFen); for (i = 0; i < k; i++) V.playUci(h[i].uci); }
    renderAll();
  }
  function step(d) { view((vw < 0 ? G.history().length : vw) + d); }
  function undo() {
    var r;
    if (!canUndo()) return;
    vw = -1; V = null; cancel(); closePromo();
    do { r = G.undo(); } while (ses.mode === 'bot' && r && G.turn !== ses.side && G.history().length);
    res = ''; over = null; sel = -1; tg = {}; msg = ''; rc = 0; clearTimeout(rt);
    if (ses.mode === 'two' && ses.af && F !== (G.turn === 'b')) { F = G.turn === 'b'; placeSquares(); }
    renderAll(); save(); bot();
  }
  function rematch() {
    start({ mode: ses.mode, side: ses.mode === 'bot' ? (ses.side === 'w' ? 'b' : 'w') : ses.side, level: ses.level, af: ses.af });
  }
  function resign() {
    if (!ses) return;
    if (!rc) { rc = 1; renderInfo(); clearTimeout(rt); rt = setTimeout(function () { rc = 0; renderInfo(); }, 4000); return; }
    clearTimeout(rt); cancel(); res = ses.mode === 'bot' ? ses.side : G.turn; after();
  }

  /* ---------- computer (synchronous search, run after the status has had a moment to paint) ---------- */
  function bot() {
    var b;
    if (!ses || over || ses.mode !== 'bot' || G.turn === ses.side || B || msg) return;
    b = B = { id: ++qid, t: now() };
    renderInfo();
    setTimeout(function () { if (B === b) think(b); }, THINK_DELAY);
  }
  function think(b) {
    var r = null, err = '', t0 = now(), ai = window.KindleAI;
    try { r = ai.think({ id: b.id, startFen: G.startFen, moves: uciList(), level: ses.level }); }
    catch (e) { err = (e && e.message) ? e.message : String(e); }
    lastThink = { ms: now() - t0, depth: r && r.depth, score: r && r.score, move: r && r.move, err: err };
    dbgInfo();
    setTimeout(function () { if (B === b) applyBot(b, r, err); }, Math.max(0, MIN_BOT - (now() - b.t)));
  }
  function applyBot(b, r, err) {
    var rec = null, l;
    B = null;
    if (err) { msg = 'Computer error: ' + err; renderInfo(); return; }
    try { rec = r && r.move ? G.playUci(r.move) : null; } catch (e) { rec = null; }
    if (!rec) {
      l = G.legalMoves();
      if (!l.length) { after(); return; }
      G.play(l[Math.floor(Math.random() * l.length)]);
    }
    after();   // while reviewing, renderBoard() keeps drawing the viewed position; only the list/strips/status change
  }

  /* ---------- diagnostics (only when ?debug is present) ---------- */
  function dbgInfo() {
    var d = $('kdbg2'), t;
    if (!d) return;
    t = 'layout ' + W + 'x' + H + (L && L.land ? ' landscape' : ' portrait') + ' square=' + Q + 'px content=' + (L ? L.content : '?') + 'px' +
      '\nKindleAI: ' + (typeof window.KindleAI) + (window.KindleAI && window.KindleAI.MAX_MS ? ' MAX_MS=' + window.KindleAI.MAX_MS : '') +
      '\npolyfills the browser was missing: ' + (window.KindleAI && window.KindleAI.polyfilled && window.KindleAI.polyfilled.length ? window.KindleAI.polyfilled.length + ' = ' + window.KindleAI.polyfilled.join(' ') : 'none') +
      '\nlast think: ' + (lastThink ? lastThink.ms + ' ms depth=' + lastThink.depth + ' score=' + lastThink.score + ' move=' + lastThink.move + (lastThink.err ? ' ERR ' + lastThink.err : '') : '-');
    setText(d, t);
  }

  /* ---------- size watching ---------- */
  var lw = 0, lh = 0;
  function check() {
    var d = dims();
    if (d[0] !== lw || d[1] !== lh) { lw = d[0]; lh = d[1]; layout(); }
  }

  /* ---------- boot ---------- */
  function init() {
    var d = load(), g, x, i, k, s = d.s;
    cfg = { mode: 'bot', col: 'w', lv: 6, af: 0 };
    if (s) {
      if (s.mode === 'bot' || s.mode === 'two') cfg.mode = s.mode;
      if (s.col === 'w' || s.col === 'b' || s.col === 'r') cfg.col = s.col;
      if (s.lv >= 1 && s.lv <= 20) cfg.lv = Math.floor(s.lv);
      cfg.af = s.af ? 1 : 0;
    }
    G = new C.Game();
    build();
    try {
      g = d.g;
      if (g) {
        x = new C.Game(g.f);
        for (i = 0; i < g.m.length; i++) if (!x.playUci(g.m[i])) throw new Error('bad move');
        if (g.mo !== 'bot' && g.mo !== 'two') throw new Error('bad mode');
        G = x; ses = { mode: g.mo, side: g.sd === 'b' ? 'b' : 'w', level: Math.min(20, Math.max(1, (g.lv | 0) || 6)), af: !!g.af };
        F = !!g.o; res = (g.rs === 'w' || g.rs === 'b') ? g.rs : '';
      }
    } catch (e) { G = new C.Game(); ses = null; F = false; res = ''; }
    lw = dims()[0]; lh = dims()[1];
    layout();
    over = ses ? fin() : null;
    renderAll();
    if (!ses) openPanel(); else if (!over) bot();
    setInterval(check, 1500);
    if (window.addEventListener) { window.addEventListener('resize', check, false); window.addEventListener('orientationchange', check, false); }
    else { window.onresize = check; }
    window.KindleChessLoaded = true;
  }
  init();
})();
