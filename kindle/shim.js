/* kindle/shim.js - ES5 polyfills for the Kindle experimental browser (very old WebKit). HAND-WRITTEN, ES3/ES5 syntax only.
 *
 * Every polyfill is guarded by feature detection, so on a modern browser this file changes nothing. It is the first part
 * of kindle.js; the transpiled engine.js / ai.js and the UI rely on exactly what is installed here (the stripped-world test
 * in test/kindle-core.test.js deletes all of it from a vm context and proves the bundle still runs).
 *
 * Installed when missing:
 *   Function.prototype.bind; Array.isArray; Object.keys / assign / defineProperty (accessor fallback through
 *   __defineGetter__/__defineSetter__ when defineProperty is absent or DOM-only - the engine has `get turn()`);
 *   Array.prototype forEach map filter some every reduce reduceRight indexOf lastIndexOf fill find findIndex includes;
 *   Array.from / Array.of; String.prototype trim includes startsWith endsWith repeat padStart padEnd;
 *   Math.imul trunc sign hypot clz32 log2; Number.isInteger; Date.now; a no-op `console` object;
 *   typed arrays Int8/Uint8/Uint8Clamped/Int16/Uint16/Int32/Uint32/Float32/Float64Array.
 *
 * TYPED ARRAYS are PLAIN ARRAYS here (zero-filled). Supported: new T(n), new T(arrayLike), T.of, T.from, .length, index
 * get/set, .fill (Array.prototype.fill), .set(arrayLike[, offset]) and the ordinary Array methods. NOT supported: buffers,
 * views, subarray (it cannot share memory), `instanceof`. Plain arrays cannot wrap/truncate on a store, so code must only
 * store values that already fit the element type: engine.js / ai.js do (every store is an int32-range integer produced by
 * | & ^ << >> >>> or small table values) - test/kindle-core.test.js audits that with range-checked typed arrays.
 * Constructors and .set()/.of()/.from() DO coerce values like the native ones; plain index stores and .fill() do not.
 *
 * If a browser has typed arrays but only the early (pre-ES2015) API, T.of and T.prototype.fill are added to the native ones.
 *
 * Polyfills defined with Object.defineProperty are non-enumerable; where defineProperty is unusable they are plain
 * assignments (enumerable), so NEVER use for..in on arrays or strings in Kindle code.
 *
 * Returns the list of polyfill names that were actually installed (exposed as KindleAI.polyfilled for diagnostics).
 */
(function (G) {
  var OP = Object.prototype, AP = Array.prototype, SP = String.prototype, FP = Function.prototype;
  var hasOwn = OP.hasOwnProperty, toStr = OP.toString, slice = AP.slice, floor = Math.floor;
  var installed = [];

  // Define a built-in-style method: non-enumerable when possible, otherwise a plain assignment.
  function def(obj, name, fn, label) {
    try { Object.defineProperty(obj, name, { value: fn, writable: true, configurable: true, enumerable: false }); } catch (e) { obj[name] = fn; }
    installed.push(label);
  }
  function toInt(v) { v = +v; return v !== v ? 0 : v === 0 || v === Infinity || v === -Infinity ? v : (v < 0 ? -1 : 1) * floor(Math.abs(v)); }
  function toLen(v) { v = toInt(v); return v < 0 ? 0 : v > 9007199254740991 ? 9007199254740991 : v; }
  function relIdx(v, len, dflt) { // clamp a relative start/end index into 0..len
    if (v === undefined) return dflt;
    v = toInt(v);
    return v < 0 ? (len + v < 0 ? 0 : len + v) : (v > len ? len : v);
  }
  function chk(o, what) { if (o === null || o === undefined) throw new TypeError(what + ' called on null or undefined'); return Object(o); }
  function fnArg(f) { if (typeof f !== 'function') throw new TypeError(f + ' is not a function'); return f; }

  // ---- Object -----------------------------------------------------------------------------------------------------
  var dpOk = false;
  try { var probe = {}; Object.defineProperty(probe, 'x', { get: function () { return 7; } }); dpOk = probe.x === 7; } catch (e0) { /* absent or DOM-only */ }
  if (!dpOk) {
    var dp0 = Object.defineProperty; // maybe DOM-only; still try it first
    Object.defineProperty = function defineProperty(o, k, d) {
      if (o === null || (typeof o !== 'object' && typeof o !== 'function')) throw new TypeError('Object.defineProperty called on non-object');
      if (dp0) { try { return dp0(o, k, d); } catch (e1) { /* fall through */ } }
      if (d.get || d.set) {
        if (typeof o.__defineGetter__ !== 'function') throw new TypeError('accessors are not supported by this browser');
        if (d.get) o.__defineGetter__(k, d.get);
        if (d.set) o.__defineSetter__(k, d.set);
      } else if ('value' in d) o[k] = d.value;
      return o;
    };
    installed.push('Object.defineProperty');
  }
  if (!Object.keys) {
    Object.keys = function keys(o) {
      var r = [], k;
      o = chk(o, 'Object.keys'); // like ES2015: primitives are boxed instead of throwing
      for (k in o) if (hasOwn.call(o, k)) r.push(k);
      return r;
    };
    installed.push('Object.keys');
  }
  if (!Object.assign) {
    Object.assign = function assign(target) {
      var to = chk(target, 'Object.assign'), i, s, k;
      for (i = 1; i < arguments.length; i++) {
        s = arguments[i];
        if (s !== null && s !== undefined) for (k in s) if (hasOwn.call(s, k)) to[k] = s[k];
      }
      return to;
    };
    installed.push('Object.assign');
  }

  // ---- Function / Array statics -------------------------------------------------------------------------------------
  if (!FP.bind) {
    def(FP, 'bind', function bind(ctx) {
      var f = fnArg(this), pre = slice.call(arguments, 1), Nop = function () {};
      var B = function () { return f.apply(this instanceof Nop ? this : ctx, pre.concat(slice.call(arguments))); };
      Nop.prototype = f.prototype; B.prototype = new Nop();
      return B;
    }, 'Function.prototype.bind');
  }
  if (!Array.isArray) { Array.isArray = function isArray(a) { return toStr.call(a) === '[object Array]'; }; installed.push('Array.isArray'); }
  if (!Array.from) {
    Array.from = function from(src, mapFn, thisArg) { // array-likes and strings only (no iterables: there is no Symbol)
      if (src === null || src === undefined) throw new TypeError('Array.from requires an array-like object');
      var isStr = typeof src === 'string', s = isStr ? src : Object(src), n = toLen(s.length), r = [], i, v;
      if (mapFn !== undefined) fnArg(mapFn);
      for (i = 0; i < n; i++) { v = isStr ? s.charAt(i) : s[i]; r[i] = mapFn ? mapFn.call(thisArg, v, i) : v; }
      return r;
    };
    installed.push('Array.from');
  }
  if (!Array.of) { Array.of = function of() { return slice.call(arguments); }; installed.push('Array.of'); }

  // ---- Array.prototype ----------------------------------------------------------------------------------------------
  if (!AP.forEach) def(AP, 'forEach', function forEach(f, t) { var o = chk(this, 'forEach'), n = toLen(o.length), i; fnArg(f); for (i = 0; i < n; i++) if (i in o) f.call(t, o[i], i, o); }, 'Array.prototype.forEach');
  if (!AP.map) def(AP, 'map', function map(f, t) { var o = chk(this, 'map'), n = toLen(o.length), r = new Array(n), i; fnArg(f); for (i = 0; i < n; i++) if (i in o) r[i] = f.call(t, o[i], i, o); return r; }, 'Array.prototype.map');
  if (!AP.filter) def(AP, 'filter', function filter(f, t) { var o = chk(this, 'filter'), n = toLen(o.length), r = [], i; fnArg(f); for (i = 0; i < n; i++) if (i in o && f.call(t, o[i], i, o)) r.push(o[i]); return r; }, 'Array.prototype.filter');
  if (!AP.some) def(AP, 'some', function some(f, t) { var o = chk(this, 'some'), n = toLen(o.length), i; fnArg(f); for (i = 0; i < n; i++) if (i in o && f.call(t, o[i], i, o)) return true; return false; }, 'Array.prototype.some');
  if (!AP.every) def(AP, 'every', function every(f, t) { var o = chk(this, 'every'), n = toLen(o.length), i; fnArg(f); for (i = 0; i < n; i++) if (i in o && !f.call(t, o[i], i, o)) return false; return true; }, 'Array.prototype.every');
  if (!AP.reduce) {
    def(AP, 'reduce', function reduce(f) {
      var o = chk(this, 'reduce'), n = toLen(o.length), i = 0, acc;
      fnArg(f);
      if (arguments.length > 1) acc = arguments[1];
      else { while (i < n && !(i in o)) i++; if (i >= n) throw new TypeError('Reduce of empty array with no initial value'); acc = o[i++]; }
      for (; i < n; i++) if (i in o) acc = f(acc, o[i], i, o);
      return acc;
    }, 'Array.prototype.reduce');
  }
  if (!AP.reduceRight) {
    def(AP, 'reduceRight', function reduceRight(f) {
      var o = chk(this, 'reduceRight'), i = toLen(o.length) - 1, acc;
      fnArg(f);
      if (arguments.length > 1) acc = arguments[1];
      else { while (i >= 0 && !(i in o)) i--; if (i < 0) throw new TypeError('Reduce of empty array with no initial value'); acc = o[i--]; }
      for (; i >= 0; i--) if (i in o) acc = f(acc, o[i], i, o);
      return acc;
    }, 'Array.prototype.reduceRight');
  }
  if (!AP.indexOf) {
    def(AP, 'indexOf', function indexOf(x, from) {
      var o = chk(this, 'indexOf'), n = toLen(o.length), i = relIdx(from, n, 0);
      for (; i < n; i++) if (i in o && o[i] === x) return i;
      return -1;
    }, 'Array.prototype.indexOf');
  }
  if (!AP.lastIndexOf) {
    def(AP, 'lastIndexOf', function lastIndexOf(x, from) {
      var o = chk(this, 'lastIndexOf'), n = toLen(o.length), i = from === undefined ? n - 1 : toInt(from);
      if (i < 0) i += n;
      if (i > n - 1) i = n - 1;
      for (; i >= 0; i--) if (i in o && o[i] === x) return i;
      return -1;
    }, 'Array.prototype.lastIndexOf');
  }
  if (!AP.fill) {
    def(AP, 'fill', function fill(v, start, end) {
      var o = chk(this, 'fill'), n = toLen(o.length), i = relIdx(start, n, 0), e = relIdx(end, n, n);
      for (; i < e; i++) o[i] = v;
      return o;
    }, 'Array.prototype.fill');
  }
  if (!AP.find) {
    def(AP, 'find', function find(f, t) { var o = chk(this, 'find'), n = toLen(o.length), i; fnArg(f); for (i = 0; i < n; i++) if (f.call(t, o[i], i, o)) return o[i]; return undefined; }, 'Array.prototype.find');
  }
  if (!AP.findIndex) {
    def(AP, 'findIndex', function findIndex(f, t) { var o = chk(this, 'findIndex'), n = toLen(o.length), i; fnArg(f); for (i = 0; i < n; i++) if (f.call(t, o[i], i, o)) return i; return -1; }, 'Array.prototype.findIndex');
  }
  if (!AP.includes) {
    def(AP, 'includes', function includes(x, from) {
      var o = chk(this, 'includes'), n = toLen(o.length), i = relIdx(from, n, 0), v;
      for (; i < n; i++) { v = o[i]; if (v === x || (x !== x && v !== v)) return true; }
      return false;
    }, 'Array.prototype.includes');
  }

  // ---- String.prototype ---------------------------------------------------------------------------------------------
  if (!SP.trim) def(SP, 'trim', function trim() { return String(chk(this, 'trim')).replace(/^[\s\uFEFF\xA0]+|[\s\uFEFF\xA0]+$/g, ''); }, 'String.prototype.trim');
  if (!SP.includes) {
    def(SP, 'includes', function includes(s, pos) { return String(chk(this, 'includes')).indexOf(String(s), pos === undefined ? 0 : toInt(pos)) !== -1; }, 'String.prototype.includes');
  }
  if (!SP.startsWith) {
    def(SP, 'startsWith', function startsWith(s, pos) {
      var str = String(chk(this, 'startsWith')), p = relIdx(pos, str.length, 0);
      s = String(s);
      return str.slice(p, p + s.length) === s;
    }, 'String.prototype.startsWith');
  }
  if (!SP.endsWith) {
    def(SP, 'endsWith', function endsWith(s, endPos) {
      var str = String(chk(this, 'endsWith')), e = relIdx(endPos, str.length, str.length);
      s = String(s);
      return e - s.length >= 0 && str.slice(e - s.length, e) === s;
    }, 'String.prototype.endsWith');
  }
  if (!SP.repeat) {
    def(SP, 'repeat', function repeat(n) {
      var str = String(chk(this, 'repeat')), r = '';
      n = toInt(n);
      if (n < 0 || n === Infinity) throw new RangeError('Invalid count value');
      while (n > 0) { if (n & 1) r += str; n = floor(n / 2); if (n) str += str; }
      return r;
    }, 'String.prototype.repeat');
  }
  function pad(str, len, fill, atStart) {
    str = String(str); len = toLen(len); fill = fill === undefined ? ' ' : String(fill);
    if (len <= str.length || fill === '') return str;
    var need = len - str.length, p = '';
    while (p.length < need) p += fill;
    p = p.slice(0, need);
    return atStart ? p + str : str + p;
  }
  if (!SP.padStart) def(SP, 'padStart', function padStart(len, fill) { return pad(chk(this, 'padStart'), len, fill, true); }, 'String.prototype.padStart');
  if (!SP.padEnd) def(SP, 'padEnd', function padEnd(len, fill) { return pad(chk(this, 'padEnd'), len, fill, false); }, 'String.prototype.padEnd');

  // ---- Math / Number / Date -----------------------------------------------------------------------------------------
  if (!Math.imul) {
    Math.imul = function imul(a, b) { // exact 32-bit integer multiply (16-bit limbs keep every partial product < 2^53)
      var ah = (a >>> 16) & 0xffff, al = a & 0xffff, bh = (b >>> 16) & 0xffff, bl = b & 0xffff;
      return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0) | 0);
    };
    installed.push('Math.imul');
  }
  if (!Math.trunc) { Math.trunc = function trunc(v) { v = +v; return v < 0 ? Math.ceil(v) : floor(v); }; installed.push('Math.trunc'); }
  if (!Math.sign) { Math.sign = function sign(v) { v = +v; return v === 0 || v !== v ? v : (v > 0 ? 1 : -1); }; installed.push('Math.sign'); }
  if (!Math.hypot) {
    Math.hypot = function hypot() {
      var s = 0, i, v, inf = false, nan = false;
      for (i = 0; i < arguments.length; i++) { v = +arguments[i]; if (v === Infinity || v === -Infinity) inf = true; else if (v !== v) nan = true; else s += v * v; }
      return inf ? Infinity : nan ? NaN : Math.sqrt(s);
    };
    installed.push('Math.hypot');
  }
  if (!Math.clz32) {
    Math.clz32 = function clz32(v) { var n = 32; v = v >>> 0; while (v) { v = v >>> 1; n--; } return n; };
    installed.push('Math.clz32');
  }
  if (!Math.log2) {
    Math.log2 = function log2(v) { // exact for powers of two
      v = +v;
      var r = Math.log(v) / Math.LN2, k = Math.round(r);
      return Math.abs(r - k) < 1e-12 && Math.pow(2, k) === v ? k : r;
    };
    installed.push('Math.log2');
  }
  if (!Number.isInteger) { Number.isInteger = function isInteger(v) { return typeof v === 'number' && isFinite(v) && floor(v) === v; }; installed.push('Number.isInteger'); }
  if (!Date.now) { Date.now = function now() { return new Date().getTime(); }; installed.push('Date.now'); }
  if (typeof G.console === 'undefined') { // some old browsers have no console at all
    var noop = function () {};
    G.console = { log: noop, info: noop, warn: noop, error: noop, debug: noop };
    installed.push('console');
  }

  // ---- typed arrays = zero-filled plain arrays ----------------------------------------------------------------------
  var TYPES = [
    ['Int8Array', 1, function (v) { return (v << 24) >> 24; }],
    ['Uint8Array', 1, function (v) { return v & 255; }],
    ['Uint8ClampedArray', 1, function (v) { v = +v; return v > 0 ? (v > 255 ? 255 : Math.round(v)) : 0; }],
    ['Int16Array', 2, function (v) { return (v << 16) >> 16; }],
    ['Uint16Array', 2, function (v) { return v & 65535; }],
    ['Int32Array', 4, function (v) { return v | 0; }],
    ['Uint32Array', 4, function (v) { return v >>> 0; }],
    ['Float32Array', 4, function (v) { return +v; }],
    ['Float64Array', 8, function (v) { return +v; }]
  ];
  function makeType(name, bytes, coerce) {
    function set(src, offset) { // typed-array .set(arrayLike[, offset]) with coercion; overlap-safe
      var n, i;
      offset = offset === undefined ? 0 : toInt(offset);
      if (src === null || src === undefined || typeof src === 'number') throw new TypeError('set: source is not array-like');
      if (src === this) src = slice.call(src);
      n = toLen(src.length);
      if (offset < 0 || offset + n > this.length) throw new RangeError('offset is out of bounds');
      for (i = 0; i < n; i++) this[offset + i] = coerce(src[i]);
    }
    function T(a) { // works with or without `new`: always returns a fresh plain Array
      var r = [], n, i;
      if (a === undefined) n = 0;
      else if (typeof a === 'number') { n = a !== a ? 0 : floor(a); if (n < 0 || n === Infinity) throw new RangeError('Invalid typed array length'); }
      else if (a !== null && typeof a === 'object' && typeof a.length === 'number') {
        n = toLen(a.length);
        for (i = 0; i < n; i++) r[i] = coerce(a[i]);
        r.set = set;
        return r;
      } else throw new TypeError(name + ' shim: only new ' + name + '(length | arrayLike) is supported');
      for (i = 0; i < n; i++) r[i] = 0;
      r.set = set;
      return r;
    }
    T.BYTES_PER_ELEMENT = bytes;
    T.of = function of() { return T(arguments); };
    T.from = function from(src, mapFn, thisArg) { return T(Array.from(src, mapFn, thisArg)); };
    G[name] = T;
    installed.push(name);
  }
  function patchNative(name) { // early WebKit typed arrays (Safari 5.1 / 6) lack the ES2015 additions the engine uses: T.of and #fill
    var T = G[name];
    if (!T.of) { T.of = function of() { var r = new T(arguments.length), i; for (i = 0; i < arguments.length; i++) r[i] = arguments[i]; return r; }; installed.push(name + '.of'); }
    if (T.prototype && !T.prototype.fill) def(T.prototype, 'fill', AP.fill, name + '.prototype.fill');
  }
  var ti;
  for (ti = 0; ti < TYPES.length; ti++) {
    if (typeof G[TYPES[ti][0]] === 'undefined') makeType(TYPES[ti][0], TYPES[ti][1], TYPES[ti][2]);
    else patchNative(TYPES[ti][0]);
  }

  return installed;
}(typeof window !== 'undefined' ? window : this))
