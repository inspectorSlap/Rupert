// Cache-bust stamp — a Firebase Hosting predeploy hook (see firebase.json).
//
// Problem it solves: the PWA shell (app.js ~127KB, styles.css ~75KB) was served
// `no-cache`, so every page view re-downloaded it — the "slow to view" lag. We now
// serve app.js/styles.css `immutable` (firebase.json) and bust the cache by CONTENT:
// this stamps a short content hash into index.html's asset refs (app.js?v=<hash>).
// A content change → new hash → new URL → browser fetches fresh; unchanged → cached.
// This replaces the manual `?v=` bump (the old, easy-to-forget staleness footgun).
//
// Runs in CI on `firebase deploy`. Idempotent: re-running restamps the current hash.
// Committed index.html carries the last-stamped hashes (so even a deploy where this
// hook didn't run still points at matching content); the hook keeps them current.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const hostingDir = path.resolve(__dirname, '..', 'hosting.local');
const hashOf = (file) =>
  crypto.createHash('sha1').update(fs.readFileSync(path.join(hostingDir, file))).digest('hex').slice(0, 10);

const vApp = hashOf('app.js');
const vCss = hashOf('styles.css');

const idxPath = path.join(hostingDir, 'index.html');
const before = fs.readFileSync(idxPath, 'utf8');
const html = before
  .replace(/(src=")app\.js(?:\?v=[^"]*)?(")/g, `$1app.js?v=${vApp}$2`)
  .replace(/(href=")styles\.css(?:\?v=[^"]*)?(")/g, `$1styles.css?v=${vCss}$2`);

// Post-condition: BOTH refs must now carry the current content hash. app.js/styles.css
// are served `immutable`, so a ref left without a version would be cached forever —
// fail loud (abort the deploy) rather than ship that footgun.
const okApp = new RegExp(`src="app\\.js\\?v=${vApp}"`).test(html);
const okCss = new RegExp(`href="styles\\.css\\?v=${vCss}"`).test(html);
if (!okApp || !okCss) {
  console.error(`[stamp-cache-bust] FAILED to stamp both refs (app.js:${okApp} styles.css:${okCss}). Aborting so immutable assets never ship unversioned.`);
  process.exit(1);
}

if (html !== before) {
  fs.writeFileSync(idxPath, html);
  console.log(`[stamp-cache-bust] stamped app.js?v=${vApp} + styles.css?v=${vCss}`);
} else {
  console.log(`[stamp-cache-bust] refs already current: app.js?v=${vApp}, styles.css?v=${vCss}`);
}
