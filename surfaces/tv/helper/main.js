// Rupert link helper: the production helper app on a Samsung TV (tv-titles-v1).
//
// Each time it is opened or comes to the front it does ONE thing and leaves:
//   (a) asks its room's gateway for one job (GET /v1/job?n=<a nonce it just made>);
//   (b) checks the job: signed with this TV's key (HMAC-SHA256), carrying its nonce, no older
//       than ten seconds, built from the same launch table this helper was built with, naming
//       one of its rows and an id that fits that row's pattern;
//   (c) launches that row's app with the row's own operation and data, the id in its slots;
//   (d) reports the outcome, signed (POST /v1/report);
//   (e) exits. It holds nothing, repeats nothing and listens to nothing.
//
// A job can only name a row and an id: the app id, the operation and every string come from the
// rows compiled into this build (RUPERT_HELPER_CONFIG.table, written by build.py from
// gateway/tv-titles/launch-table.json). The key and the gateway's address are in config.js, which
// exists only in a build copy and never in Git.
//
// Written in ES5 with its own SHA-256: it must run in the TV's web engine as a packaged app and,
// unchanged, under Node for the tests (tv/helper/harness.js).
(function (root) {
  'use strict';

  var WINDOW_MS = 10000;        // a job is taken only within ten seconds of the nonce being made
  var LEAVE_MS = 5000;          // the helper leaves five seconds after it started, whatever happened
  var ASK_MS = 4000;            // how long the gateway has to answer
  var SAFE = /^[A-Za-z0-9:\/?&=._#,+~-]{1,400}$/;      // gateway/tv_launch.py SAFE: the only characters an id is made of
  var SLOT = /%(ID|[1-9])%/g;
  var HEX32 = /^[0-9a-f]{32}$/, HEX64 = /^[0-9a-f]{64}$/, NONCE = /^[0-9a-f]{16,64}$/, TAG = /^[0-9a-f]{16}$/;
  var ROW = /^[a-z][a-z0-9-]{0,23}$/;

  // ---- SHA-256 and HMAC ---------------------------------------------------------------------------
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
    0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc,
    0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
    0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585,
    0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814,
    0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

  function sha256(bytes) {
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var length = bytes.length, bits = length * 8, i, j;
    var padded = bytes.slice(0);
    padded.push(0x80);
    while (padded.length % 64 !== 56) padded.push(0);
    for (i = 7; i >= 0; i--) padded.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 0xff);     // messages here are far below 2^32 bits
    var w = new Array(64);
    for (i = 0; i < padded.length; i += 64) {
      for (j = 0; j < 16; j++) w[j] = (padded[i + j * 4] << 24) | (padded[i + j * 4 + 1] << 16) | (padded[i + j * 4 + 2] << 8) | padded[i + j * 4 + 3];
      for (j = 16; j < 64; j++) {
        var x = w[j - 15], y = w[j - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (j = 0; j < 64; j++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + K[j] + w[j]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = [];
    for (i = 0; i < 8; i++) for (j = 3; j >= 0; j--) out.push((h[i] >>> (j * 8)) & 0xff);
    return out;
  }

  function hmac(key, message) {
    var i, block = key.length > 64 ? sha256(key) : key.slice(0);
    while (block.length < 64) block.push(0);
    var inner = [], outer = [];
    for (i = 0; i < 64; i++) { inner.push(block[i] ^ 0x36); outer.push(block[i] ^ 0x5c); }
    return sha256(outer.concat(sha256(inner.concat(message))));
  }

  function utf8(text) {
    var out = [], i, c;
    for (i = 0; i < text.length; i++) {
      c = text.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) {
        c = 0x10000 + ((c & 0x3ff) << 10) + (text.charCodeAt(++i) & 0x3ff);
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return out;
  }

  function hex(bytes) {
    var out = '', i;
    for (i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return out;
  }

  function unhex(text) {
    var out = [], i;
    for (i = 0; i < text.length; i += 2) out.push(parseInt(text.substr(i, 2), 16));
    return out;
  }

  // Compares all of both strings whatever differs, so how long it takes says nothing of where.
  function same(a, b) {
    var diff = a.length ^ b.length, i;
    for (i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
    return diff === 0;
  }

  function mac(keyHex, parts) { return hex(hmac(unhex(keyHex), utf8(parts.join('\n')))); }
  function jobMac(keyHex, job) { return mac(keyHex, ['rupert-tv-job-v1', job.job, job.row, job.id, job.n, job.tag]); }
  function reportMac(keyHex, jobId, outcome, detail) { return mac(keyHex, ['rupert-tv-report-v1', jobId, outcome, detail]); }

  // ---- the job --------------------------------------------------------------------------------------
  function isString(value) { return typeof value === 'string'; }

  // null when the job may be launched, else one word for the report: why it was refused.
  function refusal(config, job, nonce, ageMs) {
    var names = ['job', 'row', 'id', 'n', 'tag', 'mac'], count = 0, name, i;
    if (!job || typeof job !== 'object') return 'shape';
    for (name in job) if (Object.prototype.hasOwnProperty.call(job, name)) count++;
    if (count !== names.length) return 'shape';
    for (i = 0; i < names.length; i++) if (!isString(job[names[i]])) return 'shape';
    if (!HEX32.test(job.job) || !ROW.test(job.row) || !NONCE.test(job.n) || !TAG.test(job.tag) || !HEX64.test(job.mac) || job.id.length > 400) return 'shape';
    if (!same(job.n, nonce)) return 'nonce';
    if (!same(job.mac, jobMac(config.key, job))) return 'mac';
    if (!(ageMs >= 0 && ageMs <= WINDOW_MS)) return 'stale';
    if (!same(job.tag, config.table.tag)) return 'table';
    if (!Object.prototype.hasOwnProperty.call(config.table.rows, job.row)) return 'row';
    if (!SAFE.test(job.id) || !new RegExp('^(?:' + config.table.rows[job.row].pattern + ')$').test(job.id)) return 'id';
    return null;
  }

  // The launch a row and an id make: {target, operation, data: [{key, value}]}. Only called for a job that was not refused.
  function build(row, id) {
    var found = new RegExp('^(?:' + row.pattern + ')$').exec(id), data = [], i;
    for (i = 0; i < row.data.length; i++) {
      data.push({ key: row.data[i].key, value: row.data[i].value.replace(SLOT, function (whole, slot) { return slot === 'ID' ? id : found[parseInt(slot, 10)]; }) });
    }
    return { target: row.target, operation: row.operation, data: data };
  }

  function detailOf(error) {
    var name = error && isString(error.name) ? error.name : 'error';
    return name.toLowerCase().replace(/[^a-z0-9-]/g, '').substr(0, 24);
  }

  // ---- one run ---------------------------------------------------------------------------------------
  // env: {config, tizen, XMLHttpRequest, now(), random(n) -> n bytes, timer(fn, ms), show(text), exit()}
  function run(env) {
    var config = env.config, started = env.now(), finished = false, nonce, madeAt;

    function leave() {
      if (finished) return;
      finished = true;
      env.exit();
    }

    function report(jobId, outcome, detail) {
      var x = new env.XMLHttpRequest();
      try {
        x.open('POST', config.gateway + '/v1/report', true);
        // text/plain keeps this one request: with application/json the web engine first asks the
        // gateway's leave (an OPTIONS preflight) and only then posts. On 2026-12-11 the report
        // of an open that had worked never reached the gateway; the opened app takes the screen
        // within a moment, and a report that needs two round trips may be cut off by it. The
        // body is the same JSON either way: the gateway reads the body, not the header.
        x.setRequestHeader('Content-Type', 'text/plain');
        x.timeout = ASK_MS;
        x.onloadend = leave;
        x.send(JSON.stringify({ job: jobId, outcome: outcome, detail: detail, mac: reportMac(config.key, jobId, outcome, detail) }));
      } catch (e) { leave(); }
    }

    function launch(job) {
      var made = build(config.table.rows[job.row], job.id), data = [], i;
      try {
        for (i = 0; i < made.data.length; i++) data.push(new env.tizen.ApplicationControlData(made.data[i].key, [made.data[i].value]));
        var control = new env.tizen.ApplicationControl(made.operation, null, null, null, data);
        env.show('opening');
        env.tizen.application.launchAppControl(control, made.target,
          function () { report(job.job, 'launched', ''); },
          function (e) { report(job.job, 'error', detailOf(e)); });
      } catch (e) { report(job.job, 'error', 'threw'); }
    }

    function answered(text) {
      var job;
      try { job = JSON.parse(text); } catch (e) { env.show('nothing to open'); leave(); return; }
      if (!job || job.idle === true) { env.show('nothing to open'); leave(); return; }
      var why = refusal(config, job, nonce, env.now() - madeAt);
      if (why !== null) {
        env.show('not opened');
        // A report is signed for a job id only; a job that is not even shaped like one gets none.
        if (job && isString(job.job) && HEX32.test(job.job)) report(job.job, 'refused', why); else leave();
        return;
      }
      launch(job);
    }

    env.timer(leave, LEAVE_MS);
    if (!config || !isString(config.gateway) || !HEX64.test(config.key || '') || !config.table || !config.table.rows) {
      env.show('not set up');
      leave();
      return;
    }
    nonce = hex(env.random(16));
    madeAt = env.now();
    var x = new env.XMLHttpRequest();
    try {
      x.open('GET', config.gateway + '/v1/job?n=' + nonce, true);
      x.timeout = ASK_MS;
      x.onload = function () { answered(x.responseText); };
      x.onerror = x.ontimeout = function () { env.show('gateway not reached'); leave(); };
      x.send();
    } catch (e) { leave(); }
    return started;
  }

  var api = { sha256: sha256, hmac: hmac, utf8: utf8, hex: hex, unhex: unhex, same: same, jobMac: jobMac, reportMac: reportMac,
    refusal: refusal, build: build, detailOf: detailOf, run: run, WINDOW_MS: WINDOW_MS, LEAVE_MS: LEAVE_MS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---- on the TV --------------------------------------------------------------------------------------
  var busy = false;
  function random(n) {
    var bytes = [], i, buffer;
    if (root.crypto && root.crypto.getRandomValues) {
      buffer = new Uint8Array(n);
      root.crypto.getRandomValues(buffer);
      for (i = 0; i < n; i++) bytes.push(buffer[i]);
    } else {
      // No secret rests on this: the nonce only has to differ from run to run.
      for (i = 0; i < n; i++) bytes.push((Math.floor(Math.random() * 256) ^ (Date.now() >> (i % 4) * 8)) & 0xff);
    }
    return bytes;
  }
  function start() {
    if (busy) return;
    busy = true;
    run({
      config: root.RUPERT_HELPER_CONFIG, tizen: root.tizen, XMLHttpRequest: root.XMLHttpRequest,
      now: function () { return Date.now(); }, random: random,
      timer: function (fn, ms) { root.setTimeout(fn, ms); },
      show: function (text) { var s = root.document.getElementById('s'); if (s) s.textContent = text; },
      exit: function () {
        busy = false;
        try { root.tizen.application.getCurrentApplication().exit(); } catch (e) { /* not a TV: nothing to leave */ }
      }
    });
  }
  root.document.addEventListener('visibilitychange', function () { if (!root.document.hidden) start(); });
  root.addEventListener('appcontrol', start);
  root.onload = start;
})(this);
