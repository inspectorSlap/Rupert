// Request/response types (2026-11-08): a target webhook answers `200 { ok: true, reply }`, and the SE hands
// `reply` back to the sender. Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { replyOf, capReply } = require('../lib/coordinator');
const { MAX_REPLY_BYTES } = require('../lib/types');

test('a reply is read from { ok, reply }; anything else is no reply (one-way types are unchanged)', () => {
  assert.deepEqual(replyOf(JSON.stringify({ ok: true, reply: { ran: 'up', execution: 'devswarm-up-x' } })), { ran: 'up', execution: 'devswarm-up-x' });
  assert.equal(replyOf(JSON.stringify({ ok: true, reply: null })), null);
  assert.equal(replyOf(JSON.stringify({ ok: true })), undefined);
  assert.equal(replyOf('OK'), undefined);
  assert.equal(replyOf(''), undefined);
});

test('a reply over the cap is stored as a note, not the body', () => {
  const small = { unresolvedAlerts: [{ id: 'a' }] };
  assert.deepEqual(capReply(small), small);
  const big = { blob: 'x'.repeat(MAX_REPLY_BYTES + 10) };
  const capped = capReply(big);
  assert.equal(capped.truncated, true);
  assert.ok(capped.bytes > MAX_REPLY_BYTES);
});
