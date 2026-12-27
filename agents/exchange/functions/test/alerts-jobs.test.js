// The Exchange's scheduled jobs report to Life after each run (jobs.ts), and Life tells when one breaks. Runs against the
// compiled lib. How a run is kept and judged is tested in agents/life/test/scheduled-jobs.test.ts, for every agent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { jobReport } = require('../lib/jobs');
const { jobPart } = require('../lib/platform/scheduled-jobs');

const NOW = Date.parse('2027-01-20T07:00:00Z');

test('a failed nightly run makes the report red and says why', () => {
  const failed = { ok: false, lastRunAt: NOW, failures: 1, failingSince: NOW, error: '9 FAILED_PRECONDITION: The query requires an index' };
  const r = jobReport([jobPart('dailySummarizer', '0 2 * * *', failed, NOW), jobPart('sealedSweep', 'every 60 minutes', { ok: true, lastRunAt: NOW }, NOW)], 4, NOW);
  assert.equal(r.sourceAgent, 'swarm_exchange');
  assert.equal(r.sequenceNumber, 4);
  assert.equal(r.health, 'red');
  assert.match(r.healthReason, /dailySummarizer.*requires an index/);
  assert.doesNotMatch(r.healthReason, /sealedSweep/);
  assert.equal(Date.parse(r.periodEnd) - Date.parse(r.periodStart), 3_600_000);
});

test('all well is green, with no reason', () => {
  const r = jobReport([jobPart('sealedSweep', 'every 60 minutes', { ok: true, lastRunAt: NOW }, NOW)], 1, NOW);
  assert.equal(r.health, 'green');
  assert.equal('healthReason' in r, false);
});
