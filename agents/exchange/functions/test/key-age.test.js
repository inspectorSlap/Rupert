// Every agent's key must keep rotating, and the exchange says so when one doesn't. Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { overdueKeys, KEY_MAX_AGE_DAYS } = require('../lib/key-age');
const { alertSummary } = require('../lib/alerts');

const NOW = Date.parse('2026-12-13T14:00:00Z');
const ago = (days) => new Date(NOW - days * 86_400_000).toISOString();
const agent = (over) => ({ agentId: 'rupert-x', registeredAt: ago(300), ...over });

test('a key rotated within the limit is fine, one past it is not', () => {
  assert.deepEqual(overdueKeys([agent({ keyRotatedAt: ago(KEY_MAX_AGE_DAYS) })], NOW), []);
  assert.match(overdueKeys([agent({ keyRotatedAt: ago(KEY_MAX_AGE_DAYS + 1) })], NOW)[0].reason, /last rotated 46 days ago/);
});

test('an agent that has never rotated is measured from its registration', () => {
  assert.match(overdueKeys([agent({})], NOW)[0].reason, /never rotated in 300 days/);
  assert.deepEqual(overdueKeys([agent({ registeredAt: ago(3) })], NOW), []);
});

test('a rotation that was never confirmed is named, even on a young key', () => {
  assert.deepEqual(overdueKeys([agent({ keyRotatedAt: ago(5), pendingSince: ago(0.1) })], NOW), []);
  assert.match(overdueKeys([agent({ keyRotatedAt: ago(5), pendingSince: ago(2) })], NOW)[0].reason, /never confirmed/);
});

test('an unreadable date counts as overdue, not as fine', () => {
  assert.equal(overdueKeys([agent({ keyRotatedAt: 'garbage' })], NOW).length, 1);
});

test('the page names the agent and the reason', () => {
  const s = alertSummary({ kind: 'key_overdue', type: 'KEY_ROTATION', agentId: 'rupert-pm', reason: 'never rotated in 231 days' });
  assert.match(s, /overdue for rotation.*rupert-pm.*231 days/);
});
