const { EventEmitter } = require('node:events');
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../lib/auth');
const alerts = require('../lib/alerts');
const seam = require('../lib/seam');
const firestorePath = require.resolve('firebase-admin/firestore');
const originalFirestore = require(firestorePath);
let storage;

require.cache[firestorePath].exports = { ...originalFirestore, getFirestore: () => storage() };
const { postCommand } = require('../lib/coordinator');
const { dailySummarizer } = require('../lib/summarizer');
require.cache[firestorePath].exports = originalFirestore;

const payload = {
  requestId: 'request-1',
  eventId: 'calendar-event-1',
  bookedStart: '2026-11-23T15:00:00Z',
  bookedEnd: '2026-11-23T15:30:00Z',
  attendeeEmail: 'attendee@example.test',
};
const receiverUrl = 'https://life.example.test/callback';

function call(body = {}) {
  const res = Object.assign(new EventEmitter(), {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; this.emit('finish'); },
  });
  return postCommand({
    method: 'POST',
    headers: { 'x-rupert-run-mode': 'production', 'x-swarm-api-key': 'fixture' },
    body: { type: 'BOOKING_CONFIRMED', idempotencyKey: 'pm-booking-confirmed-1', payload, ...body },
  }, res).then(() => res);
}

function callbackStorage() {
  const commands = new Map();
  const deadLetters = [];
  return {
    commands,
    deadLetters,
    db: {
      collection(name) {
        if (name === 'commands') return { doc: id => ({ id }) };
        if (name === 'agents') return { doc: agentId => {
          assert.equal(agentId, 'rupert-life');
          return {
            get: async () => ({
              exists: true,
              data: () => ({ webhookUrl: receiverUrl, webhookSecret: 'fixture-receiver-secret' }),
            }),
          };
        } };
        if (name === 'deadLetters') return { add: async data => { deadLetters.push(data); } };
        throw new Error(`Unexpected collection ${name}`);
      },
      async runTransaction(work) {
        const writes = new Map();
        const result = await work({
          get: async ref => ({ data: () => commands.get(ref.id) }),
          set: (ref, data) => writes.set(ref.id, data),
          update: (ref, patch) => {
            assert.ok(commands.has(ref.id));
            writes.set(ref.id, { ...commands.get(ref.id), ...patch });
          },
        });
        for (const [id, command] of writes) commands.set(id, command);
        return result;
      },
    },
  };
}

function setup(t, agentId = 'rupert-pm') {
  t.mock.method(auth, 'authenticateRequest', async () => ({ agentId, accessScopes: ['commands:write'], trustLevel: 2 }));
  const alert = t.mock.method(alerts, 'raiseUnhandled', async () => {});
  const stamp = t.mock.method(seam, 'stampHop', async () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network call'); });
  const fixture = callbackStorage();
  storage = mock.fn(() => fixture.db);
  return { ...fixture, alert, fetch, stamp };
}

test('BOOKING_CONFIRMED refuses an unauthorized sender before storage or forwarding', async t => {
  const { alert, fetch } = setup(t, 'rupert-life');
  const response = await call({ fromAgentId: 'rupert-pm' });
  assert.equal(response.statusCode, 403);
  assert.equal(storage.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(alert.mock.calls[0].arguments[0].kind, 'wrong_sender');
});

test('BOOKING_CONFIRMED distinguishes invalid input from a failed storage claim', async t => {
  const { fetch } = setup(t);
  const invalid = await call({ payload: { ...payload, bookedEnd: payload.bookedStart } });
  assert.equal(invalid.statusCode, 400);
  assert.equal(storage.mock.callCount(), 0);
  storage.mock.mockImplementation(() => ({
    collection: () => ({ doc: id => ({ id }) }),
    runTransaction: async () => { throw new Error('Fixture claim storage unavailable'); },
  }));
  const unavailable = await call();
  assert.equal(unavailable.statusCode, 500);
  assert.deepEqual(unavailable.body, { error: 'Booking result could not be accepted' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('BOOKING_CONFIRMED has one active delivery, returns conflict for changed content, and replays acceptance', async t => {
  const { commands, fetch, stamp } = setup(t);
  let receiverResponded;
  let observedDelivery;
  const sawDelivery = new Promise(resolve => { observedDelivery = resolve; });
  const receiver = new Promise(resolve => { receiverResponded = resolve; });
  fetch.mock.mockImplementation(async () => {
    observedDelivery();
    return receiver;
  });
  const first = call();
  await sawDelivery;
  const pending = await call();
  assert.equal(pending.statusCode, 200);
  assert.equal(pending.body.status, 'pending');
  const conflict = await call({ payload: { ...payload, eventId: 'different-event' } });
  assert.equal(conflict.statusCode, 409);
  assert.deepEqual(conflict.body, { commandId: pending.body.commandId, status: 'conflict' });

  receiverResponded(Response.json({ ok: true }));
  const accepted = await first;
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(accepted.body, { commandId: pending.body.commandId, status: 'accepted' });
  const replay = await call();
  assert.deepEqual(replay.body, accepted.body);
  assert.equal(commands.get(pending.body.commandId).status, 'done');
  // A booking receipt outlives the meeting it booked by 30 days, so a late retry still finds its receipt.
  assert.ok(commands.get(pending.body.commandId).expireAt.toMillis() >= Date.parse(payload.bookedEnd) + 30 * 86_400_000);
  assert.ok(commands.get(pending.body.commandId).expireAt.toMillis() >= Date.now() + 7 * 86_400_000 - 60_000);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, receiverUrl);
  assert.equal(options.headers['x-webhook-secret'], 'fixture-receiver-secret');
  assert.deepEqual(JSON.parse(options.body), {
    commandId: pending.body.commandId, type: 'BOOKING_CONFIRMED', payload, fromAgentId: 'rupert-pm',
  });
  assert.deepEqual(stamp.mock.calls.map(entry => entry.arguments[0].role), ['caller-out', 'receiver-in']);
});

test('BOOKING_CONFIRMED reports the failed receiver and retries the same command after recovery', async t => {
  const { commands, fetch, deadLetters, alert } = setup(t);
  fetch.mock.mockImplementationOnce(async () => new Response('fixture unavailable', { status: 503 }));
  fetch.mock.mockImplementation(async () => Response.json({ ok: true }));
  const rejected = await call();
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.body.status, 'dead');
  assert.match(rejected.body.error, /HTTP 503/);
  assert.equal(commands.get(rejected.body.commandId).status, 'dead');
  assert.equal(deadLetters[0].commandId, rejected.body.commandId);
  assert.ok(deadLetters[0].expireAt.toMillis() > Date.now() + 29 * 86_400_000, 'a dead letter carries its expiry');
  assert.equal(alert.mock.calls[0].arguments[0].kind, 'dead_command');
  const recovered = await call();
  assert.deepEqual(recovered.body, { commandId: rejected.body.commandId, status: 'accepted' });
  assert.equal(commands.get(rejected.body.commandId).status, 'done');
  assert.equal(fetch.mock.callCount(), 2);
});

test('the daily summary deletes nothing and records how many documents each retained collection holds', async () => {
  const counts = { commands: 120, pmReceipts: 2, deadLetters: 3, exchangeAlerts: 2, signals: 1, sealedAudit: 9, sealedRate: 1 };
  const written = [];
  const deleted = [];
  const empty = { docs: [], size: 0, empty: true };
  storage = () => ({
    collection(name) {
      const query = {
        where: () => query,
        get: async () => empty,
        count: () => ({ get: async () => ({ data: () => ({ count: counts[name] }) }) }),
        doc: id => ({ set: async data => { assert.equal(name, 'summaries'); written.push({ id, data }); }, delete: async () => deleted.push(id) }),
      };
      return query;
    },
    batch() { throw new Error('the summary writes no batch: TTL removes expired documents (retention.ts)'); },
  });
  await dailySummarizer.run({});
  assert.equal(written.length, 1);
  assert.deepEqual(written[0].data.stored, counts);
  assert.deepEqual(deleted, []);
});
