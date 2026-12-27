// The TypeScript client (sdk/) against the real postCommand handler. Fakes only the sender's identity and storage.
// `npm run build` builds the client first.
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../lib/auth');
const booking = require('../lib/booking-delivery');
const { postCommand } = require('../lib/coordinator');
const { SwarmExchangeClient } = require('@rupert/swarm-sdk');

const payload = { requestId: 'request-1', eventId: 'event-1', bookedStart: '2026-11-23T15:00:00Z', bookedEnd: '2026-11-23T15:30:00Z' };

/** Sends one command through the client into the handler. Returns the client's answer and the run mode the Exchange recorded. */
async function send(t, config = {}) {
  t.mock.method(auth, 'authenticateRequest', async key => {
    assert.equal(key, 'fixture');
    return { agentId: 'rupert-pm', accessScopes: ['commands:write'], trustLevel: 2 };
  });
  const claim = t.mock.method(booking, 'claimBookingDelivery', async () => ({ status: 'pending', commandId: 'command-1' }));
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://exchange.example.test/postCommand');
    const res = Object.assign(new EventEmitter(), {
      statusCode: 0,
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; this.emit('finish'); },
    });
    await postCommand({ method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) }, res);
    return Response.json(res.body, { status: res.statusCode });
  });
  const client = new SwarmExchangeClient({ baseUrl: 'https://exchange.example.test', apiKey: 'fixture', ...config });
  const answer = await client.postCommand('BOOKING_CONFIRMED', payload, 'booking-1');
  return { answer, runMode: claim.mock.calls[0].arguments[2] };
}

test('the Exchange accepts a command from the client, as a production one by default', async t => {
  assert.deepEqual(await send(t), { answer: { commandId: 'command-1', status: 'pending' }, runMode: 'production' });
});

test('the client sends the run mode it is given', async t => {
  assert.equal((await send(t, { runMode: 'eval' })).runMode, 'eval');
});
