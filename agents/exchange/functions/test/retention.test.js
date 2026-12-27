// Retention (retention.ts): every growing collection is bounded by a TTL on `expireAt`. Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { commandExpiryMs, RETENTION, TTL_COLLECTIONS } = require('../lib/retention');

const DAY = 86_400_000;
const now = Date.parse('2026-11-27T12:00:00Z');

test('a settled command is kept for the idempotency window from when it settled', () => {
  for (const status of ['done', 'dead']) {
    const ms = commandExpiryMs({ status, createdAt: '2026-11-01T00:00:00Z', processedAt: '2026-11-20T00:00:00Z' }, now);
    assert.equal(ms, Date.parse('2026-11-20T00:00:00Z') + 7 * DAY);
  }
});

test('an unsettled command has a ceiling, so one a crash left processing cannot stay forever', () => {
  for (const status of ['pending', 'processing']) {
    assert.equal(commandExpiryMs({ status, createdAt: '2026-11-20T00:00:00Z' }, now), Date.parse('2026-11-20T00:00:00Z') + 30 * DAY);
  }
});

test('a booking receipt is kept 30 days past the meeting it booked, or the settled window if that is later', () => {
  const far = { status: 'done', createdAt: '2026-11-20T00:00:00Z', processedAt: '2026-11-20T00:00:00Z', type: 'BOOKING_CONFIRMED', payload: { bookedEnd: '2027-01-10T15:30:00Z' } };
  assert.equal(commandExpiryMs(far, now), Date.parse('2027-01-10T15:30:00Z') + 30 * DAY);
  const past = { ...far, payload: { bookedEnd: '2026-10-01T15:30:00Z' } };
  assert.equal(commandExpiryMs(past, now), Date.parse('2026-11-20T00:00:00Z') + 7 * DAY);
});

test('every retained collection has a TTL policy on expireAt in firestore.indexes.json, and nothing else does', () => {
  const idx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.indexes.json'), 'utf8'));
  const ttl = (idx.fieldOverrides ?? []).filter(o => o.ttl).map(o => `${o.collectionGroup}.${o.fieldPath}`).sort();
  assert.deepEqual(ttl, TTL_COLLECTIONS.map(c => `${c}.expireAt`).sort());
});

test('every write to a retained collection sets expireAt', () => {
  // The writes, by file: each `collection('<retained>')` (or its COL_ constant) that stores a document must carry expireAt.
  const src = path.join(__dirname, '..', 'src');
  const files = ['coordinator.ts', 'booking-delivery.ts', 'alerts.ts', 'sealed/exchange.ts'];
  const writes = [
    /collection\('commands'\)\.doc\([^)]*\)\.set\(([^;]*)\)/g,
    /collection\('deadLetters'\)\.add\(\{([\s\S]*?)\}\)/g,
    /collection\('signals'\)[\s\S]*?signalRef\.set\(([^;]*)\)/g,
    /ref\.create\((\{[^;]*\})/g,
    /ref\.set\((\{ count:[^;]*\})/g, // an alert's recurrence pushes its expiry out; `{ delivered: true }` only marks an existing one
    /collection\(COL_AUDIT\)\.add\(([^;]*)\)/g,
    /tx\.set\(rateRef, (\{[^;]*\})/g,
    /tx\.set\(ref, \{ \.\.\.command,([^;]*)\)/g,
  ];
  let seen = 0;
  for (const f of files) {
    const text = fs.readFileSync(path.join(src, f), 'utf8');
    for (const re of writes) for (const m of text.matchAll(re)) { seen++; assert.match(m[1], /expireAt/, `${f}: ${m[0].slice(0, 90)}`); }
  }
  assert.ok(seen >= 9, `found ${seen} writes`);
  assert.ok(RETENTION.commandSettled > 0);
});
