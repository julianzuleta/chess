#!/usr/bin/env node
// Run `node stamp.js` before every deploy.
// Hashes every shipped asset and writes the hash into `const VERSION='...'` in sw.js, so browsers see a changed
// service worker (=> re-precache, drop old cache) exactly when something shipped changed. Also prints sizes.
//   node stamp.js --check   exit 1 if sw.js is stale (for CI / pre-deploy hooks), writes nothing
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const D = __dirname, rd = f => fs.readFileSync(path.join(D, f));
const SHIPPED = ['index.html', 'engine.js', 'ai.js', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png',
  'icon-512.png', 'icon-maskable.png', 'apple-touch-icon.png', 'sw.js'];
const REQUIRED = ['index.html', 'engine.js', 'app.js', 'sw.js'];       // ai.js may be missing while under construction
const FIRST_LOAD = ['index.html', 'engine.js', 'app.js'];              // ai.js loads lazily on the first bot game
const VER = /^const VERSION='[^']*';?[ \t]*$/m;

const files = SHIPPED.filter(f => fs.existsSync(path.join(D, f)));
const missing = SHIPPED.filter(f => !files.includes(f));
if (REQUIRED.some(f => missing.includes(f))) { console.error('missing required file(s): ' + REQUIRED.filter(f => missing.includes(f)).join(', ')); process.exit(1); }

let sw = rd('sw.js').toString();
if (!VER.test(sw)) { console.error("sw.js has no single line `const VERSION='...';`"); process.exit(1); }
const h = crypto.createHash('sha256');
for (const f of [...files].sort()) h.update(f + '\0').update(f === 'sw.js' ? sw.replace(VER, '') : rd(f)).update('\0');
const version = 'chess-' + h.digest('hex').slice(0, 10);

if (process.argv.includes('--check')) {
  if (!sw.includes(`const VERSION='${version}'`)) { console.error(`sw.js is stale (expected ${version}) - run: node stamp.js`); process.exit(1); }
  console.log('sw.js is up to date: ' + version);
} else {
  const next = sw.replace(VER, `const VERSION='${version}';`);
  if (next !== sw) fs.writeFileSync(path.join(D, 'sw.js'), next);
  console.log(`VERSION ${version}${next === sw ? ' (unchanged)' : ' (sw.js updated)'}`);
}

const kb = n => (n / 1024).toFixed(1).padStart(7) + ' KB';
const sizes = {};
console.log('\n' + 'file'.padEnd(24) + 'raw'.padStart(10) + 'gzip'.padStart(10) + 'brotli'.padStart(10));
for (const f of files) {
  const b = fs.readFileSync(path.join(D, f));
  sizes[f] = [b.length, zlib.gzipSync(b, { level: 9 }).length, zlib.brotliCompressSync(b).length];
  console.log(f.padEnd(24) + sizes[f].map(kb).join(''));
}
const sum = list => [0, 1, 2].map(i => list.reduce((a, f) => a + (sizes[f] ? sizes[f][i] : 0), 0));
console.log('-'.repeat(54));
console.log('first load'.padEnd(24) + sum(FIRST_LOAD).map(kb).join('') + '   (' + FIRST_LOAD.join(' + ') + ')');
console.log('everything precached'.padEnd(24) + sum(files).map(kb).join(''));
if (missing.length) console.log('\nnot present (skipped): ' + missing.join(', '));
