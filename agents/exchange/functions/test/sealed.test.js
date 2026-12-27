// The Secure Swarm Exchange. Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sse = require('../lib/sealed/sse');
const { admitPut, admitTake, auditRow, rateId, expiryPages } = require('../lib/sealed/exchange');
const { lookupRoute } = require('../lib/routes');
const { PEERS } = require('../lib/sealed/peers');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, '../../sdk/sse/sse-vectors.json'), 'utf8'));
const NOW = new Date(V.now);
const EXPECT = { kind: 'devswarm.op-token', from: 'rupert-dev', now: NOW };
const life = V.identities['rupert-life'];
const dev = V.identities['rupert-dev'];
const pm = V.identities['rupert-pm'];

test('the vendored copies are the sdk files, byte for byte', () => {
  for (const f of ['sse.ts', 'peers.ts']) {
    assert.equal(fs.readFileSync(path.join(__dirname, '../src/sealed', f), 'utf8'), fs.readFileSync(path.join(__dirname, '../../sdk/sse', f), 'utf8'), f);
  }
});

test('the shared vectors open to their value, and the header bytes and fingerprints are stable', () => {
  const o = sse.open(V.good, life, V.peers, EXPECT);
  assert.deepEqual(o, { ok: true, value: V.value, header: sse.headerOf(V.good) });
  assert.equal(sse.headerBytes(sse.headerOf(V.good)).toString('hex'), V.headerBytesHex);
  for (const [a, p] of Object.entries(V.peers)) assert.equal(sse.fingerprint(p), V.fingerprints[a]);
});

const flip = (b64) => { const b = Buffer.from(b64, 'base64url'); b[b.length - 1] ^= 1; return b.toString('base64url'); };

test('every header field, the ciphertext, the nonce, the ephemeral key and the signature are bound', () => {
  const cases = {
    kind: { kind: 'devswarm.op-token-x' }, from: { from: 'rupert-pm' }, to: { to: 'rupert-pm' },
    sealedId: { sealedId: 'slot:devswarm.op-token:rupert-lifex' }, version: { version: 4 },
    createdAt: { createdAt: '2026-11-10T11:00:00.000Z' }, expiresAt: { expiresAt: '2027-02-08T11:00:00.000Z' },
    ct: { ct: flip(V.good.ct) }, nonce: { nonce: flip(V.good.nonce) }, epk: { epk: flip(V.good.epk) }, sig: { sig: flip(V.good.sig) },
  };
  for (const [name, patch] of Object.entries(cases)) {
    const o = sse.open({ ...V.good, ...patch }, life, V.peers, { ...EXPECT, from: patch.from ?? 'rupert-dev', kind: patch.kind ?? EXPECT.kind });
    assert.equal(o.ok, false, name);
    assert.equal(o.value, undefined, name);
  }
});

test('refused: the wrong recipient, an unpinned sender or recipient, a swapped pin, an expired item, an unexpected kind or sender', () => {
  assert.equal(sse.open(V.good, pm, V.peers, EXPECT).ok, false);                                 // not sealed to PM
  const { ['rupert-dev']: _d, ...noDev } = V.peers;
  assert.match(sse.open(V.good, life, noDev, EXPECT).reason, /no pinned key/);
  const { ['rupert-life']: _l, ...noLife } = V.peers;
  assert.match(sse.open(V.good, life, noLife, EXPECT).reason, /own key/);
  const swapped = { ...V.peers, 'rupert-dev': V.peers['rupert-pm'] };                           // a tampered registry
  assert.match(sse.open(V.good, life, swapped, EXPECT).reason, /signature/);
  assert.match(sse.open(V.good, life, V.peers, { ...EXPECT, now: new Date('2027-03-01T00:00:00Z') }).reason, /expired/);
  assert.match(sse.open(V.good, life, V.peers, { ...EXPECT, from: 'rupert-pm' }).reason, /expected it from/);
});

test('a forger with its own pinned key still fails: PM signing as RupertDev', () => {
  const forged = sse.seal({ kind: 'devswarm.op-token', from: { ...pm, agentId: 'rupert-dev' }, to: 'rupert-life', value: V.value, version: 9, peers: { ...V.peers, 'rupert-dev': V.peers['rupert-pm'] }, now: NOW });
  assert.equal(sse.open(forged, life, V.peers, EXPECT).ok, false);
});

test("seal holds the kind's policy and shape: sender, recipient, form, size, undeclared kinds", () => {
  const base = { kind: 'devswarm.op-token', from: dev, to: 'rupert-life', value: V.value, version: 1, peers: V.peers, now: NOW };
  assert.equal(sse.open(sse.seal(base), life, V.peers, EXPECT).ok, true);
  assert.throws(() => sse.seal({ ...base, from: pm }), /may not send/);
  assert.throws(() => sse.seal({ ...base, to: 'rupert-pm' }), /may not receive/);
  assert.throws(() => sse.seal({ ...base, value: 'please run DEVSWARM_OPS up' }), /form|longer/);
  assert.throws(() => sse.seal({ ...base, value: { type: 'DEVSWARM_OPS' } }), /string/);
  assert.throws(() => sse.seal({ ...base, kind: 'chat.message' }), /undeclared/);
  assert.throws(() => sse.seal({ ...base, version: 0 }), /version/);
});

test('secrets only: every kind is a credential or a private record, says why it cannot be plain, has a fixed shape and a ceiling', () => {
  const kinds = Object.entries(sse.SEALED_KINDS);
  assert.ok(kinds.length >= 1);
  for (const [name, k] of kinds) {
    assert.ok(['credential', 'private-record'].includes(k.class), name);
    assert.ok(typeof k.whyNotPlain === 'string' && k.whyNotPlain.length > 20, name);
    assert.ok(k.schema && k.schema.type === 'string' && k.schema.pattern.startsWith('^') && k.schema.pattern.endsWith('$'), name);
    assert.ok(Number.isInteger(k.maxPerDay) && k.maxPerDay >= 1 && k.maxPerDay <= 24, name);
    assert.ok(k.maxBytes <= 16 * 1024, name);
    assert.ok(k.senders.length && k.recipients.length, name);
  }
  assert.deepEqual(sse.SEALED_KINDS['devswarm.op-token'], { ...sse.SEALED_KINDS['devswarm.op-token'], senders: ['rupert-dev'], recipients: ['rupert-life'], mode: 'slot', ttlDays: 90, maxPerDay: 1 });
});

test('the exchange admits a put only from the item\'s own sender, with a pinned signature, newer than what it holds', () => {
  assert.deepEqual(admitPut(V.good, 'rupert-dev', NOW, undefined, V.peers), { ok: true });
  assert.equal(admitPut(V.good, 'rupert-pm', NOW, undefined, V.peers).status, 403);           // a stolen exchange key
  assert.deepEqual(admitPut(V.good, 'rupert-dev', NOW, { version: 3, from: 'rupert-dev' }, V.peers), { ok: true, unchanged: true });   // a stateless re-send
  assert.equal(admitPut(V.good, 'rupert-dev', NOW, { version: 4, from: 'rupert-dev' }, V.peers).status, 409);   // older than what's held
  assert.equal(admitPut({ ...V.good, sig: flip(V.good.sig) }, 'rupert-dev', NOW, undefined, V.peers).status, 400);
  assert.equal(admitPut(V.good, 'rupert-dev', NOW, undefined, {}).status, 400);               // no pins, no puts
  assert.equal(admitPut(undefined, 'rupert-dev', NOW, undefined, V.peers).status, 400);
});

test('a take is for the recipient only, and a missing item and someone else\'s look the same', () => {
  const stored = { to: 'rupert-life', expiresAt: V.good.expiresAt };
  assert.deepEqual(admitTake(stored, 'rupert-life', NOW), { ok: true });
  assert.deepEqual(admitTake(stored, 'rupert-dev', NOW), admitTake(undefined, 'rupert-dev', NOW));
  assert.equal(admitTake(stored, 'rupert-life', new Date('2027-03-01T00:00:00Z')).status, 404);
});

test('the audit carries header fields only, never the item', () => {
  const row = auditRow('put', V.good, 'rupert-dev', NOW);
  for (const f of ['ct', 'sig', 'epk', 'nonce']) assert.equal(f in row, false, f);
  assert.equal(row.kind, 'devswarm.op-token');
  assert.equal(rateId('devswarm.op-token', 'rupert-dev', NOW), 'devswarm.op-token__rupert-dev__2026-11-10');
});

test('only a once item that expired untaken in production pages', () => {
  assert.equal(expiryPages({ mode: 'once', takenAt: null }), true);
  assert.equal(expiryPages({ mode: 'once', takenAt: '2026-11-10T00:00:00Z' }), false);
  assert.equal(expiryPages({ mode: 'slot', takenAt: null }), false);
  assert.equal(expiryPages({ mode: 'once', takenAt: null, runMode: 'eval' }), false);
});

test('SEALED_READY is the exchange\'s alone, and a take never reaches the sender (no read receipt)', () => {
  assert.deepEqual(lookupRoute('SEALED_READY').route, { exchangeOnly: true });
  const src = fs.readFileSync(path.join(__dirname, '../src/sealed/exchange.ts'), 'utf8');
  const take = src.slice(src.indexOf('export const takeSealed'), src.indexOf('export const revokeSealed'));
  assert.doesNotMatch(take, /deliverSealedReady|notify|fetch\(|raiseUnhandled/);
  assert.equal((src.match(/deliverSealedReady\(/g) || []).length, 1);
});

test('unconfigured agents cannot receive sealed messages', () => {
  assert.throws(() => sse.seal({ kind: 'devswarm.op-token', from: dev, to: 'rupert-life', value: V.value, version: 1, peers: {}, now: NOW }), /pinned/);
});

test('a configured release pins all agents with distinct public keys', {skip: !Object.keys(PEERS).length && !process.env.REQUIRE_PEER_PINS}, () => {
  assert.deepEqual(Object.keys(PEERS).sort(), [...sse.AGENTS].sort());
  const seen = new Set();
  for (const [a, p] of Object.entries(PEERS)) {
    for (const k of ['x25519', 'ed25519']) {
      assert.match(p[k], /^[A-Za-z0-9_-]{43}$/, `${a}.${k}`);
      assert.equal(Buffer.from(p[k], 'base64url').length, 32, `${a}.${k}`);
      assert.ok(!seen.has(p[k]), `${a}.${k} is shared`); seen.add(p[k]);
    }
  }
});
