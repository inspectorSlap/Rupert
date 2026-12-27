// The exchange records every hop on the lens itself (2026-11-09). Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { exchangeSeamId, seamRecordOf, stampHop, provenanceForRunMode } = require('../lib/seam');

const hop = { role: 'caller-out', from: 'rupert-life', to: 'rupert-dev', type: 'DEVSWARM_OPS', commandId: 'c-1', runMode: 'production' };

test('a hop is named <from>→<to>.<type in kebab case>', () => {
  assert.equal(exchangeSeamId('rupert-life', 'rupert-dev', 'DEVSWARM_OPS'), 'life→dev.devswarm-ops');
  assert.equal(exchangeSeamId('rupert-pm', 'rupert-life', 'OPERATOR_ALERT'), 'pm→life.operator-alert');
  assert.equal(exchangeSeamId('rupert-otto', 'rupert-life', 'AGENT_STATUS_SUMMARY'), 'otto→life.agent-status-summary');
  assert.equal(exchangeSeamId('rupert-newbie', 'rupert-pr', 'X_Y'), 'newbie→pr.x-y');
});

test('both sides of a hop carry the commandId as the exchange id, on the seam sentinel surface', () => {
  const out = seamRecordOf(hop);
  const back = seamRecordOf({ ...hop, role: 'receiver-in' });
  assert.deepEqual(out, { stamp: { exchangeSeamId: 'life→dev.devswarm-ops', exchangeId: 'c-1', role: 'caller-out', actingAgentId: 'rupert-life' }, surfaceId: '__seam_path__', correlationId: 'se-c-1' });
  assert.equal(back.stamp.exchangeId, out.stamp.exchangeId);
  assert.equal(back.stamp.role, 'receiver-in');
  assert.equal(back.stamp.actingAgentId, 'rupert-dev', 'the receiving side acts for the target');
});

test('production is the lens production-state provenance; everything else is exploratory', () => {
  assert.equal(provenanceForRunMode('production'), 'scheduled_production_eval');
  assert.equal(provenanceForRunMode('test'), 'pre_deploy_gate');
  assert.equal(provenanceForRunMode('whatever'), 'manual_production_run');
});

test('a stamp never fails the hop: an error or a slow lens is false, not a throw', async () => {
  const seen = [];
  assert.equal(await stampHop(hop, 1000, async (h) => { seen.push(h); }), true);
  assert.deepEqual(seen, [hop]);
  assert.equal(await stampHop(hop, 1000, async () => { throw new Error('lens down'); }), false);
  const t0 = Date.now();
  assert.equal(await stampHop(hop, 50, () => new Promise((r) => setTimeout(r, 2000))), false);
  assert.ok(Date.now() - t0 < 1000, 'gave up at the timeout');
  assert.equal(await stampHop({ ...hop, commandId: '' }, 1000, async () => {}), false);
});
