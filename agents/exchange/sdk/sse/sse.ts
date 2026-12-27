// The Secure Swarm Exchange: seal and open.
//
// ONE implementation, vendored byte-for-byte into every agent from the exchange repo's sdk/sse/ (scripts/sse-vendor.sh).
// Every repo's CI opens the same vectors (sse-vectors.json), so a drifted copy fails a build, not a send.
// Node's built-in crypto only, and no imports between the vendored files (they compile as CommonJS or ESM).
//
// A secret is sealed to its recipient and signed by its sender. The exchange stores and carries the sealed item but
// can't read it (no private key) and can't forge one (every agent checks signatures against keys pinned in code).
//
//   key  = HKDF-SHA256(X25519(epk, recipient), salt = epk ‖ recipient public key, info = "rupert-sse/v1")
//   ct   = AES-256-GCM(key, nonce, JSON(value)), associated data = the header; the 16-byte tag is appended
//   sig  = Ed25519(sender, "rupert-sse/v1\n" ‖ header ‖ epk ‖ nonce ‖ ct)
//
// The header (kind, from, to, sealedId, version, createdAt, expiresAt) is bound by both the GCM tag and the
// signature, so an item can't be replayed under another kind, recipient, sender or version.
//
// SECRETS ONLY: a kind exists only for a credential or a private record, with a fixed shape
// checked on both ends, a rate ceiling, and no read receipt. Ordinary requests go over the plain exchange, where
// operator and the lens see them. Kinds are operator's to add (operator-only in every repo).
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes, randomUUID, sign, verify, type KeyObject,
} from 'node:crypto';

export const SSE_VERSION = 1 as const;
const INFO = 'rupert-sse/v1';
/** The sealed item's cap, whatever the kind. */
export const MAX_SEALED_BYTES = 64 * 1024;

export type AgentId = 'rupert-life' | 'rupert-pm' | 'rupert-pr' | 'rupert-dev' | 'rupert-otto';
export const AGENTS: readonly AgentId[] = ['rupert-life', 'rupert-pm', 'rupert-pr', 'rupert-dev', 'rupert-otto'];

// ─── Kinds ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The plaintext's fixed shape. Only what a declared kind needs; a new shape is a reviewed change here. */
export type SealedSchema = { type: 'string'; pattern: string; maxLength: number };

export interface SealedKind {
  senders: readonly AgentId[];
  recipients: readonly AgentId[];
  /** slot: one current value per (kind, recipient), re-readable until replaced or expired. once: deleted on take. */
  mode: 'slot' | 'once';
  /** Expires unread after this many days (a slot is refreshed on each seal). */
  ttlDays: number;
  /** The plaintext limit, in bytes of its JSON. */
  maxBytes: number;
  /** Accepted puts per sender per UTC day. Over it is refused and alerted: a kind starting to carry traffic. */
  maxPerDay: number;
  class: 'credential' | 'private-record';
  /** Why this can't be a plain exchange message. A kind without a reason doesn't exist. */
  whyNotPlain: string;
  describe: string;
  schema: SealedSchema;
}

export const SEALED_KINDS: Readonly<Record<string, SealedKind>> = {
  'devswarm.op-token': {
    senders: ['rupert-dev'],
    recipients: ['rupert-life'],
    mode: 'slot',
    ttlDays: 90,
    maxBytes: 64,
    maxPerDay: 1,
    class: 'credential',
    whyNotPlain: "it's the devSwarm console's operator credential: a plain message would put it in the exchange's log and on the lens",
    describe: "The devSwarm console's op token, for the Copy button on operator's devSwarm card",
    schema: { type: 'string', pattern: '^[0-9a-f]{40}$', maxLength: 40 },   // `openssl rand -hex 20` (infra/startup.sh)
  },
};

/** Why `value` doesn't fit `kind`'s shape, or null. */
export function schemaViolation(k: SealedKind, value: unknown): string | null {
  const bytes = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
  if (bytes > k.maxBytes) return `plaintext is ${bytes} bytes, over the kind's ${k.maxBytes}`;
  const s = k.schema;
  if (s.type === 'string') {
    if (typeof value !== 'string') return 'plaintext must be a string';
    if (value.length > s.maxLength) return `plaintext is longer than ${s.maxLength}`;
    if (!new RegExp(s.pattern).test(value)) return "plaintext doesn't match the kind's form";
    return null;
  }
  return 'unknown schema type';
}

// ─── Identities and pins ─────────────────────────────────────────────────────────────────────────────────────

/** An agent's public halves: raw 32-byte keys, base64url. This is what's pinned in code (peers). */
export interface PublicIdentity { x25519: string; ed25519: string }
/** The private identity, kept only in the agent's own Secret Manager as SSE_IDENTITY. Never logged. */
export interface Identity { agentId: AgentId; x25519: { d: string; x: string }; ed25519: { d: string; x: string } }
export type Peers = Readonly<Partial<Record<AgentId, PublicIdentity>>>;

export function generateIdentity(agentId: AgentId): Identity {
  const enc = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' }) as { d: string; x: string };
  const sig = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }) as { d: string; x: string };
  return { agentId, x25519: { d: enc.d, x: enc.x }, ed25519: { d: sig.d, x: sig.x } };
}

export function publicOf(id: Identity): PublicIdentity {
  return { x25519: id.x25519.x, ed25519: id.ed25519.x };
}

/** A short, stable label for a public identity (the health page, a pin review). */
export function fingerprint(p: PublicIdentity): string {
  return createHash('sha256').update(`x25519:${p.x25519}|ed25519:${p.ed25519}`).digest('hex').slice(0, 32);
}

/** Parse SSE_IDENTITY as read from Secret Manager. Throws without echoing the value. */
export function parseIdentity(raw: string): Identity {
  let j: Identity;
  try { j = JSON.parse(raw) as Identity; } catch { throw new Error('SSE_IDENTITY is not JSON'); }
  if (!j || !AGENTS.includes(j.agentId) || !j.x25519?.d || !j.x25519?.x || !j.ed25519?.d || !j.ed25519?.x) {
    throw new Error('SSE_IDENTITY is malformed');
  }
  return j;
}

const okp = (crv: 'X25519' | 'Ed25519', x: string, d?: string): KeyObject =>
  d ? createPrivateKey({ key: { kty: 'OKP', crv, x, d }, format: 'jwk' })
    : createPublicKey({ key: { kty: 'OKP', crv, x }, format: 'jwk' });

const samePublic = (a: PublicIdentity | undefined, b: PublicIdentity): boolean =>
  !!a && a.x25519 === b.x25519 && a.ed25519 === b.ed25519;

// ─── The sealed item ─────────────────────────────────────────────────────────────────────────────────────────

export interface SealedHeader {
  v: typeof SSE_VERSION;
  kind: string;
  from: AgentId;
  to: AgentId;
  sealedId: string;
  version: number;
  createdAt: string;
  expiresAt: string;
}
export interface Sealed extends SealedHeader { epk: string; nonce: string; ct: string; sig: string }

/** The slot's fixed id: a new version replaces the last one. */
export const slotId = (kind: string, to: AgentId): string => `slot:${kind}:${to}`;

/** The header's one byte form: the GCM associated data and the start of what's signed. */
export function headerBytes(h: SealedHeader): Buffer {
  return Buffer.from(JSON.stringify([h.v, h.kind, h.from, h.to, h.sealedId, h.version, h.createdAt, h.expiresAt]), 'utf8');
}

function signedBytes(h: SealedHeader, epk: string, nonce: string, ct: string): Buffer {
  return Buffer.concat([Buffer.from(`${INFO}\n`, 'utf8'), headerBytes(h),
    Buffer.from(epk, 'base64url'), Buffer.from(nonce, 'base64url'), Buffer.from(ct, 'base64url')]);
}

function aeadKey(shared: Buffer, epk: string, recipientX: string): Buffer {
  const salt = Buffer.concat([Buffer.from(epk, 'base64url'), Buffer.from(recipientX, 'base64url')]);
  return Buffer.from(hkdfSync('sha256', shared, salt, INFO, 32));
}

export const headerOf = (s: SealedHeader): SealedHeader => ({
  v: s.v, kind: s.kind, from: s.from, to: s.to, sealedId: s.sealedId, version: s.version, createdAt: s.createdAt, expiresAt: s.expiresAt,
});

export interface SealInput {
  kind: string;
  from: Identity;
  to: AgentId;
  value: unknown;
  /** Monotonic per slot (a later seal must carry a higher version); 1 for a `once` item. */
  version: number;
  peers: Peers;
  now?: Date;
  kinds?: Readonly<Record<string, SealedKind>>;
}

/** Seal `value` to `to`. Throws on any policy breach: an undeclared kind, a sender or recipient it doesn't allow,
 *  an unpinned key (ours or theirs), or a value outside the kind's shape. */
export function seal(i: SealInput): Sealed {
  const kinds = i.kinds ?? SEALED_KINDS;
  const k = kinds[i.kind];
  if (!k) throw new Error(`sse: undeclared kind ${i.kind}`);
  if (!k.senders.includes(i.from.agentId)) throw new Error(`sse: ${i.from.agentId} may not send ${i.kind}`);
  if (!k.recipients.includes(i.to)) throw new Error(`sse: ${i.to} may not receive ${i.kind}`);
  if (!samePublic(i.peers[i.from.agentId], publicOf(i.from))) throw new Error(`sse: our own key isn't the one pinned for ${i.from.agentId}`);
  const them = i.peers[i.to];
  if (!them) throw new Error(`sse: no pinned key for ${i.to}`);
  if (!Number.isInteger(i.version) || i.version < 1) throw new Error('sse: version must be a positive integer');
  const bad = schemaViolation(k, i.value);
  if (bad) throw new Error(`sse: ${i.kind}: ${bad}`);

  const now = i.now ?? new Date();
  const header: SealedHeader = {
    v: SSE_VERSION, kind: i.kind, from: i.from.agentId, to: i.to,
    sealedId: k.mode === 'slot' ? slotId(i.kind, i.to) : `once:${i.kind}:${i.to}:${randomUUID()}`,
    version: i.version, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + k.ttlDays * 86_400_000).toISOString(),
  };
  const eph = generateKeyPairSync('x25519');
  const epk = (eph.publicKey.export({ format: 'jwk' }) as { x: string }).x;
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: okp('X25519', them.x25519) });
  const nonceB = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', aeadKey(shared, epk, them.x25519), nonceB);
  c.setAAD(headerBytes(header));
  const ctB = Buffer.concat([c.update(Buffer.from(JSON.stringify(i.value), 'utf8')), c.final(), c.getAuthTag()]);
  const nonce = nonceB.toString('base64url');
  const ct = ctB.toString('base64url');
  const sig = sign(null, signedBytes(header, epk, nonce, ct), okp('Ed25519', i.from.ed25519.x, i.from.ed25519.d)).toString('base64url');
  return { ...header, epk, nonce, ct, sig };
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Everything checkable without the recipient's private key: shape, the kind's policy, the sender's pinned
 *  signature, size and dates. The exchange runs this on every put; open() runs it first. Null when it passes. */
export function verifySealed(s: Sealed, peers: Peers, opts: { now?: Date; kinds?: Readonly<Record<string, SealedKind>> } = {}): string | null {
  const kinds = opts.kinds ?? SEALED_KINDS;
  if (!s || typeof s !== 'object') return 'not a sealed item';
  if (s.v !== SSE_VERSION) return `unsupported version ${String(s.v)}`;
  for (const f of ['epk', 'nonce', 'ct', 'sig'] as const) if (typeof s[f] !== 'string' || !B64URL.test(s[f])) return `bad ${f}`;
  if (Buffer.byteLength(JSON.stringify(s), 'utf8') > MAX_SEALED_BYTES) return 'sealed item is over the size cap';
  const k = kinds[s.kind];
  if (!k) return `undeclared kind ${String(s.kind)}`;
  if (!k.senders.includes(s.from)) return `${String(s.from)} may not send ${s.kind}`;
  if (!k.recipients.includes(s.to)) return `${String(s.to)} may not receive ${s.kind}`;
  if (!Number.isInteger(s.version) || s.version < 1) return 'bad version';
  const want = k.mode === 'slot' ? slotId(s.kind, s.to) : `once:${s.kind}:${s.to}:`;
  if (k.mode === 'slot' ? s.sealedId !== want : !(typeof s.sealedId === 'string' && s.sealedId.startsWith(want) && s.sealedId.length > want.length)) return 'sealedId does not match the kind';
  const created = Date.parse(s.createdAt);
  const expires = Date.parse(s.expiresAt);
  if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= created) return 'bad dates';
  if (expires - created > k.ttlDays * 86_400_000 + 60_000) return "expiry is past the kind's ttl";
  const now = (opts.now ?? new Date()).getTime();
  if (expires <= now) return 'expired';
  if (created > now + 5 * 60_000) return 'created in the future';
  if (Buffer.from(s.ct, 'base64url').length < 17 || Buffer.from(s.nonce, 'base64url').length !== 12 || Buffer.from(s.epk, 'base64url').length !== 32) return 'bad lengths';
  const pin = peers[s.from];
  if (!pin) return `no pinned key for ${s.from}`;
  let good = false;
  try { good = verify(null, signedBytes(headerOf(s), s.epk, s.nonce, s.ct), okp('Ed25519', pin.ed25519), Buffer.from(s.sig, 'base64url')); } catch { good = false; }
  return good ? null : 'signature does not verify against the pinned key';
}

export type OpenResult = { ok: true; value: unknown; header: SealedHeader } | { ok: false; reason: string };

/** Open an item sealed to `me`. Refuses (never a partial value) unless: our key is the pinned one, the item is for
 *  us, it's the kind and sender we expected, it verifies, it decrypts, and the plaintext fits the kind. */
export function open(s: Sealed, me: Identity, peers: Peers, expect: { kind: string; from: AgentId; now?: Date; kinds?: Readonly<Record<string, SealedKind>> }): OpenResult {
  const kinds = expect.kinds ?? SEALED_KINDS;
  if (!samePublic(peers[me.agentId], publicOf(me))) return { ok: false, reason: `our own key isn't the one pinned for ${me.agentId}` };
  if (s?.to !== me.agentId) return { ok: false, reason: 'not sealed to us' };
  if (s.kind !== expect.kind) return { ok: false, reason: `expected ${expect.kind}, got ${String(s.kind)}` };
  if (s.from !== expect.from) return { ok: false, reason: `expected it from ${expect.from}, got ${String(s.from)}` };
  const bad = verifySealed(s, peers, { now: expect.now, kinds });
  if (bad) return { ok: false, reason: bad };
  let value: unknown;
  try {
    const shared = diffieHellman({ privateKey: okp('X25519', me.x25519.x, me.x25519.d), publicKey: okp('X25519', s.epk) });
    const ctB = Buffer.from(s.ct, 'base64url');
    const d = createDecipheriv('aes-256-gcm', aeadKey(shared, s.epk, me.x25519.x), Buffer.from(s.nonce, 'base64url'));
    d.setAAD(headerBytes(headerOf(s)));
    d.setAuthTag(ctB.subarray(ctB.length - 16));
    value = JSON.parse(Buffer.concat([d.update(ctB.subarray(0, ctB.length - 16)), d.final()]).toString('utf8'));
  } catch {
    return { ok: false, reason: 'does not decrypt' };
  }
  const shape = schemaViolation(kinds[s.kind]!, value);
  if (shape) return { ok: false, reason: `plaintext refused: ${shape}` };
  return { ok: true, value, header: headerOf(s) };
}
