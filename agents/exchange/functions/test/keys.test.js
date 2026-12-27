// Agent key rotation (2026-11-14): two phases, a grace window, never a lockout. Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { keyMatch, hashApiKey } = require('../lib/auth');
const { planRotation, planConfirm, DEFAULT_GRACE_HOURS } = require('../lib/keys');

const NOW = Date.parse('2026-11-14T12:00:00Z');
const reg = (over = {}) => ({ agentId: 'rupert-pm', name: 'PM', trustLevel: 'high', accessScopes: [], lastHeartbeat: '', apiKeyHash: hashApiKey('old'), webhookUrl: 'https://pm/hook', webhookSecret: 'wh-old', ...over });
let n = 0;
const mint = () => `minted-${++n}`;

test('rotation mints a PENDING key and webhook secret; live auth is untouched until the agent confirms', () => {
  const r = reg();
  const plan = planRotation(r, '2026-11-14T12:00:00Z', mint);
  assert.equal(plan.update.pendingKeyHash, hashApiKey(plan.apiKey));
  assert.equal(plan.update.pendingWebhookSecret, plan.webhookSecret);
  assert.ok(!('apiKeyHash' in plan.update), 'the current key is not replaced by a rotation alone');
  const after = { ...r, ...plan.update };
  assert.equal(keyMatch(after, hashApiKey('old'), NOW), 'current');
  assert.equal(keyMatch(after, hashApiKey(plan.apiKey), NOW), null, 'a pending key is never accepted for requests');
});

test('an agent with no webhook gets no webhook secret', () => {
  assert.equal(planRotation(reg({ webhookUrl: undefined }), 't', mint).webhookSecret, null);
});

test('confirming promotes the new key; the old one stays valid only for the grace window', () => {
  const r = { ...reg(), ...planRotation(reg(), 't', () => 'new').update };
  const done = { ...r, ...planConfirm(r, NOW, 24) };
  assert.equal(keyMatch(done, hashApiKey('new'), NOW), 'current');
  assert.equal(keyMatch(done, hashApiKey('old'), NOW), 'previous');
  assert.equal(keyMatch(done, hashApiKey('old'), NOW + 24 * 3_600_000 + 1), null, 'after the grace the old key is dead');
  assert.equal(done.webhookSecret, 'new', 'the SE now sends the new webhook secret');
  assert.equal(done.pendingKeyHash, null);
});

test('a key replaced twice is gone: only the immediately previous key has a grace', () => {
  let r = reg();
  for (const k of ['k1', 'k2']) { r = { ...r, ...planRotation(r, 't', () => k).update }; r = { ...r, ...planConfirm(r, NOW, 24) }; }
  assert.equal(keyMatch(r, hashApiKey('k2'), NOW), 'current');
  assert.equal(keyMatch(r, hashApiKey('k1'), NOW), 'previous');
  assert.equal(keyMatch(r, hashApiKey('old'), NOW), null);
});

test('confirm with nothing pending is refused; a nonsense grace falls back, a tiny one is floored', () => {
  assert.throws(() => planConfirm(reg(), NOW, 24), /no pending key/);
  const r = { ...reg(), ...planRotation(reg(), 't', () => 'n').update };
  assert.equal(Date.parse(planConfirm(r, NOW, NaN).previousKeyValidUntil), NOW + DEFAULT_GRACE_HOURS * 3_600_000);
  assert.equal(Date.parse(planConfirm(r, NOW, 0).previousKeyValidUntil), NOW + 1 * 3_600_000);
});
