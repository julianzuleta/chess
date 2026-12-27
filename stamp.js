#!/usr/bin/env node
// Run `node stamp.js` before every deploy.
// Hashes every shipped asset and writes the hash into `const VERSION='...'` in sw.js, so browsers see a changed
// service worker (=> re-precache, drop old cache) exactly when something shipped changed. Also prints sizes.
// Kindle mode (`?kindle`): kindle.html + kindle.js (built by `node tools/build-kindle.js`) are shipped and hashed too, but are NOT
// precached; the `?v=` token of `<script src="kindle.js?v=...">` in kindle.html is rewritten to the content hash of kindle.js.
//   node stamp.js --check   exit 1 if sw.js or the kindle.html token is stale (for CI / pre-deploy hooks), writes nothing
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const D = __dirname, rd = f => fs.readFileSync(path.join(D, f));
const SHIPPED = ['index.html', 'engine.js', 'ai.js', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png',
  'icon-512.png', 'icon-maskable.png', 'apple-touch-icon.png', 'sw.js', 'kindle.html', 'kindle.js'];
const KINDLE = ['kindle.html', 'kindle.js'];                          // optional, shipped, hashed, but not precached by sw.js
const KTOKEN = /(kindle\.js\?v=)[0-9a-z]*/;                           // in kindle.html
const REQUIRED = ['index.html', 'engine.js', 'app.js', 'sw.js'];       // ai.js may be missing while under construction
const FIRST_LOAD = ['index.html', 'engine.js', 'app.js'];              // ai.js loads lazily on the first bot game
const VER = /^const VERSION='[^']*';?[ \t]*$/m;

const files = SHIPPED.filter(f => fs.existsSync(path.join(D, f)));
const missing = SHIPPED.filter(f => !files.includes(f));
if (REQUIRED.some(f => missing.includes(f))) { console.error('missing required file(s): ' + REQUIRED.filter(f => missing.includes(f)).join(', ')); process.exit(1); }

let sw = rd('sw.js').toString();
if (!VER.test(sw)) { console.error("sw.js has no single line `const VERSION='...';`"); process.exit(1); }
// kindle.html carries the content hash of kindle.js as `kindle.js?v=<hash>` (the URL changes exactly when kindle.js does)
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const check = process.argv.includes('--check');
let khtml = null, kstale = false;
if (files.includes('kindle.html')) {
  const cur = rd('kindle.html').toString();
  if (!KTOKEN.test(cur)) { console.error('kindle.html has no `<script src="kindle.js?v=...">` token'); process.exit(1); }
  khtml = files.includes('kindle.js') ? cur.replace(KTOKEN, '$1' + sha(rd('kindle.js')).slice(0, 10)) : cur;
  kstale = khtml !== cur;
}
if (files.includes('kindle.js') && !files.includes('kindle.html')) console.warn('warning: kindle.js without kindle.html');
const bytes = f => f === 'kindle.html' && khtml !== null ? Buffer.from(khtml) : rd(f);
const h = crypto.createHash('sha256');
for (const f of [...files].sort()) h.update(f + '\0').update(f === 'sw.js' ? sw.replace(VER, '') : bytes(f)).update('\0');
const version = 'chess-' + h.digest('hex').slice(0, 10);

if (check) {
  if (kstale) { console.error('kindle.html is stale (kindle.js?v= token does not match kindle.js) - run: node stamp.js'); process.exit(1); }
  if (!sw.includes(`const VERSION='${version}'`)) { console.error(`sw.js is stale (expected ${version}) - run: node stamp.js`); process.exit(1); }
  console.log('sw.js is up to date: ' + version + (khtml !== null ? '; kindle.html token ' + (/kindle\.js\?v=([0-9a-z]*)/.exec(khtml)[1]) : ''));
} else {
  const next = sw.replace(VER, `const VERSION='${version}';`);
  if (next !== sw) fs.writeFileSync(path.join(D, 'sw.js'), next);
  if (kstale) fs.writeFileSync(path.join(D, 'kindle.html'), khtml);
  console.log(`VERSION ${version}${next === sw ? ' (unchanged)' : ' (sw.js updated)'}` + (khtml !== null ? `; kindle.html -> kindle.js?v=${/kindle\.js\?v=([0-9a-z]*)/.exec(khtml)[1]}${kstale ? ' (updated)' : ' (unchanged)'}` : ''));
}

const kb = n => (n / 1024).toFixed(1).padStart(7) + ' KB';
const sizes = {};
console.log('\n' + 'file'.padEnd(24) + 'raw'.padStart(10) + 'gzip'.padStart(10) + 'brotli'.padStart(10));
for (const f of files) {
  const b = bytes(f);
  sizes[f] = [b.length, zlib.gzipSync(b, { level: 9 }).length, zlib.brotliCompressSync(b).length];
  console.log(f.padEnd(24) + sizes[f].map(kb).join(''));
}
const sum = list => [0, 1, 2].map(i => list.reduce((a, f) => a + (sizes[f] ? sizes[f][i] : 0), 0));
console.log('-'.repeat(54));
console.log('first load'.padEnd(24) + sum(FIRST_LOAD).map(kb).join('') + '   (' + FIRST_LOAD.join(' + ') + ')');
console.log('everything precached'.padEnd(24) + sum(files.filter(f => !KINDLE.includes(f))).map(kb).join(''));
const kfiles = KINDLE.filter(f => files.includes(f));
if (kfiles.length) console.log('kindle first load'.padEnd(24) + sum(kfiles).map(kb).join('') + '   (' + kfiles.join(' + ') + '; not precached)');
if (missing.length) console.log('\nnot present (skipped): ' + missing.join(', '));
