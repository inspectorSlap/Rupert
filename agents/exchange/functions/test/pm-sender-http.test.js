// Exercise postCommand's real authorization order. Fake only identity/storage/alert boundaries.
const { EventEmitter } = require('node:events');
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../lib/auth');
const alerts = require('../lib/alerts');
const firestorePath = require.resolve('firebase-admin/firestore');
const originalFirestore = require(firestorePath);
let reads = 0;
let filters = [];
const query = {
  where: (...args) => { filters.push(args); return query; },
  limit: () => query,
  get: async () => ({ empty: false, docs: [{ id: 'existing-command' }] }),
};
require.cache[firestorePath].exports = { ...originalFirestore, getFirestore: () => {
  reads++;
  return { collection: () => query };
} };
const { postCommand } = require('../lib/coordinator');
require.cache[firestorePath].exports = originalFirestore;
const types = ['BIGQUERY_QUERY', 'SCHEDULING_REQUEST', 'BOOKING_CONFIRM', 'TICKET_CREATE', 'CLICKUP_QUERY', 'WORK_ALERTS_QUERY', 'VOICE_UPDATED'];
for (const type of types) {
  test(`${type} uses the authenticated key identity despite a spoofed Life sender`, async () => {
    const authenticate = mock.method(auth, 'authenticateRequest', async () => ({ agentId: 'rupert-pr', accessScopes: ['commands:write'], trustLevel: 2 }));
    const alert = mock.method(alerts, 'raiseUnhandled', async () => {});
    reads = 0;
    const res = Object.assign(new EventEmitter(), { statusCode: 0, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; this.emit('finish'); } });
    try {
      await postCommand({ method: 'POST', headers: { 'x-rupert-run-mode': 'production', 'x-swarm-api-key': 'fixture' }, body: { type, idempotencyKey: 'one', payload: {}, fromAgentId: 'rupert-life' } }, res);
      assert.equal(res.statusCode, 403); assert.equal(reads, 0);
      assert.equal(alert.mock.calls[0].arguments[0].kind, 'wrong_sender');
    } finally { authenticate.mock.restore(); alert.mock.restore(); }
  });
}
test('Life continues through the same route guard to its own idempotency lookup', async () => {
  const authenticate = mock.method(auth, 'authenticateRequest', async () => ({ agentId: 'rupert-life', accessScopes: ['commands:write'], trustLevel: 1 }));
  reads = 0; filters = [];
  const res = Object.assign(new EventEmitter(), { statusCode: 0, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; this.emit('finish'); } });
  try {
    await postCommand({ method: 'POST', headers: { 'x-rupert-run-mode': 'production', 'x-swarm-api-key': 'fixture' }, body: { type: 'BOOKING_CONFIRM', idempotencyKey: 'one', payload: {} } }, res);
    assert.equal(res.statusCode, 200); assert.equal(res.body.status, 'duplicate'); assert.equal(reads, 1);
    assert.deepEqual(filters, [['idempotencyKey', '==', 'one'], ['agentId', '==', 'rupert-life']]);
  } finally { authenticate.mock.restore(); }
});
