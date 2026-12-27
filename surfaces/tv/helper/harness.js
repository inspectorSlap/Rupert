// Runs main.js under Node with a fake `tizen` object, a fake XMLHttpRequest and a clock the cases
// move: node harness.js CASES.json prints one JSON document of results. The cases, and the
// judgement of the results, are tv/helper/test_helper.py's: it signs jobs with the gateway's own
// code (gateway/tv_titles.py) and compares launches with gateway/tv_launch.py, so the helper and
// the gateway are checked against each other, not each against itself.
'use strict';
var fs = require('fs');
var path = require('path');
var helper = require(path.join(__dirname, 'main.js'));
var cases = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
var out = { digests: [], refusals: [], builds: [], runs: [] };

cases.digests.forEach(function (c) {
  out.digests.push({ sha256: helper.hex(helper.sha256(helper.utf8(c.message))), hmac: helper.hex(helper.hmac(helper.unhex(c.key), helper.utf8(c.message))) });
});
cases.refusals.forEach(function (c) {
  var why;
  try { why = helper.refusal(c.config || cases.config, c.job, c.nonce, c.age); } catch (e) { why = 'THREW ' + e.message; }
  out.refusals.push(why);
});
cases.builds.forEach(function (c) {
  out.builds.push(helper.build(cases.config.table.rows[c.row], c.id));
});

cases.runs.forEach(function (c) {
  var clock = 1000000, result = { asked: [], launched: [], reports: [], shown: [], exits: 0, timers: [] };
  var timers = [];
  function XHR() { this.headers = {}; }
  XHR.prototype.open = function (method, url) { this.method = method; this.url = url; };
  XHR.prototype.setRequestHeader = function (name, value) { this.headers[name] = value; };
  XHR.prototype.send = function (body) {
    var self = this;
    result.asked.push(this.method + ' ' + this.url);
    if (this.method === 'GET') {
      clock += c.delay || 0;
      if (c.answer === null) { if (self.onerror) self.onerror(); return; }
      self.responseText = c.answer;
      if (self.onload) self.onload();
    } else {
      result.reports.push({ body: JSON.parse(body), type: this.headers['Content-Type'] });
      if (self.onloadend) self.onloadend();
    }
  };
  var tizen = {
    ApplicationControlData: function (key, value) { this.key = key; this.value = value; },
    ApplicationControl: function (operation, uri, mime, category, data) { this.operation = operation; this.uri = uri; this.mime = mime; this.category = category; this.data = data; },
    application: {
      launchAppControl: function (control, target, ok, failed) {
        if (c.launch === 'throw') throw new Error('launch threw');
        result.launched.push({ target: target, operation: control.operation, uri: control.uri, mime: control.mime, category: control.category,
          data: control.data.map(function (d) { return { key: d.key, value: d.value }; }), extra: arguments.length });
        if (c.launch === 'error') failed({ name: 'NotFoundError', message: 'no such app' }); else ok();
      }
    }
  };
  helper.run({
    config: Object.prototype.hasOwnProperty.call(c, 'config') ? c.config : cases.config, tizen: tizen, XMLHttpRequest: XHR,
    now: function () { return clock; },
    random: function (n) { var b = [], i; for (i = 0; i < n; i++) b.push(i + 1); return b; },
    timer: function (fn, ms) { timers.push(fn); result.timers.push(ms); },
    show: function (text) { result.shown.push(text); },
    exit: function () { result.exits += 1; }
  });
  result.exitsBeforeDeadline = result.exits;
  timers.forEach(function (fn) { fn(); });        // the five-second deadline passes
  out.runs.push(result);
});
process.stdout.write(JSON.stringify(out));
