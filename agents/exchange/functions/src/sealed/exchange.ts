// The Secure Swarm Exchange, the exchange's side.
//
// The exchange is a courier, not a custodian: it stores sealed items it can't open, checks each put against the
// kind's policy and the sender's PINNED signature (so a stolen exchange key alone can't put a forged item), and
// tells the recipient with an ordinary SEALED_READY message, built here from the stored header and recorded on the
// lens like any hop. It never sees a plaintext, and it logs and audits header fields only.
//
// Secrets only: no read receipt and no reply. A take reports nothing to the sender, the audit
// isn't readable by agents, and SEALED_READY carries no free-form field. Kinds live in sse.ts (vendored, operator-only).
import { onRequest } from 'firebase-functions/v2/https';
import { scheduledJob } from '../jobs';
import { getFirestore } from 'firebase-admin/firestore';
import { authenticateRequest } from '../auth';
import { resolveRunMode } from '../platform/context';
import { raiseUnhandled } from '../alerts';
import { deliverSealedReady } from '../coordinator';
import { LENS_SECRETS } from '../seam';
import { SEALED_KINDS, headerOf, verifySealed, type Peers, type Sealed, type SealedHeader } from './sse';
import { PEERS } from './peers';
import { expireAfter, RETENTION } from '../retention';

export const COL_SEALED = 'sealed';
export const COL_AUDIT = 'sealedAudit';
export const COL_RATE = 'sealedRate';

export type Verdict = { ok: true; unchanged?: true } | { ok: false; status: number; reason: string };

/** May the agent authenticated as `agentId` put `s`? Pure: the pinned keys and the clock are arguments.
 *  The SAME version again from its own sender is `unchanged`: a stateless sender (RupertDev's door) may re-send what
 *  it already sealed without a write, a ping, an alert or a count against the ceiling. An older version is refused. */
export function admitPut(s: Sealed, agentId: string, now: Date, stored: { version: number; from?: string } | undefined, peers: Peers = PEERS): Verdict {
  const bad = verifySealed(s, peers, { now });
  if (bad) return { ok: false, status: 400, reason: bad };
  if (s.from !== agentId) return { ok: false, status: 403, reason: `the item says it's from ${s.from}, but ${agentId} sent it` };
  if (stored && stored.version === s.version && stored.from === s.from) return { ok: true, unchanged: true };
  if (stored && stored.version >= s.version) return { ok: false, status: 409, reason: `version ${s.version} is not newer than the stored ${stored.version}` };
  return { ok: true };
}

/** May `agentId` take the stored item? Pure. A missing item and someone else's look the same (no existence leak). */
export function admitTake(stored: { to: string; expiresAt: string } | undefined, agentId: string, now: Date): Verdict {
  if (!stored || stored.to !== agentId) return { ok: false, status: 404, reason: 'no such item' };
  if (Date.parse(stored.expiresAt) <= now.getTime()) return { ok: false, status: 404, reason: 'expired' };
  return { ok: true };
}

/** The per-kind, per-sender, per-UTC-day counter's id. Pure. */
export function rateId(kind: string, from: string, now: Date): string {
  return `${kind}__${from}__${now.toISOString().slice(0, 10)}`.replace(/[^A-Za-z0-9_.-]/g, '_');
}

/** One audit row: header fields only, never the item. Pure. */
export function auditRow(event: 'put' | 'take' | 'revoke' | 'expired' | 'refused', h: Partial<SealedHeader>, by: string, now: Date, reason?: string) {
  return {
    event, by, at: now.toISOString(),
    kind: h.kind ?? null, from: h.from ?? null, to: h.to ?? null, sealedId: h.sealedId ?? null,
    version: h.version ?? null, expiresAt: h.expiresAt ?? null,
    ...(reason ? { reason: reason.slice(0, 300) } : {}),
  };
}

/** What a refused put is audited under: whatever header fields are readable, nothing else. Pure. */
function looseHeader(s: unknown): Partial<SealedHeader> {
  const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).slice(0, 120) : undefined);
  return {
    kind: str('kind'), from: str('from') as SealedHeader['from'], to: str('to') as SealedHeader['to'],
    sealedId: str('sealedId'), version: typeof o.version === 'number' ? o.version : undefined, expiresAt: str('expiresAt'),
  };
}

async function audit(row: ReturnType<typeof auditRow>): Promise<void> {
  await getFirestore().collection(COL_AUDIT).add({ ...row, expireAt: expireAfter(Date.now(), RETENTION.sealedAudit) }).catch(e => console.error('sse: audit write failed', e?.message));
}

class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** POST { sealed }: the sender stores an item sealed to its recipient, who then gets SEALED_READY. */
export const putSealed = onRequest({ cors: false, secrets: LENS_SECRETS }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const rawRunMode = (req.headers['x-rupert-run-mode'] as string | undefined)?.trim();
  if (!rawRunMode) { res.status(400).json({ error: 'Missing x-rupert-run-mode header' }); return; }
  const agent = await authenticateRequest(req.headers['x-swarm-api-key'] as string);
  if (!agent) { res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' }); return; }
  if (!agent.accessScopes.includes('commands:write')) { res.status(403).json({ error: 'Agent missing commands:write scope' }); return; }
  const { runMode } = resolveRunMode(req.headers, agent.agentId);

  const s = (req.body as { sealed?: Sealed })?.sealed as Sealed;
  const now = new Date();
  const db = getFirestore();
  let unchanged = false;
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection(COL_SEALED).doc(String(s?.sealedId ?? '').replace(/\//g, '_') || '_');
      const snap = await tx.get(ref);
      const verdict = admitPut(s, agent.agentId, now, snap.exists ? { version: Number(snap.get('version')), from: String(snap.get('from')) } : undefined);
      if (!verdict.ok) throw new Refused(verdict.status, verdict.reason);
      if (verdict.unchanged) { unchanged = true; return; }
      const k = SEALED_KINDS[s.kind]!;
      const rateRef = db.collection(COL_RATE).doc(rateId(s.kind, s.from, now));
      const count = Number((await tx.get(rateRef)).get('count') ?? 0);
      if (count >= k.maxPerDay) throw new Refused(429, `${s.kind} is at its ceiling of ${k.maxPerDay} a day from ${s.from}`);
      tx.set(rateRef, { kind: s.kind, from: s.from, day: now.toISOString().slice(0, 10), count: count + 1, expireAt: expireAfter(now.getTime(), RETENTION.sealedRate) });
      tx.set(ref, {
        ...headerOf(s), epk: s.epk, nonce: s.nonce, ct: s.ct, sig: s.sig,
        mode: k.mode, runMode, storedAt: now.toISOString(), takenAt: null, lastTakenAt: null,
      });
    });
  } catch (e) {
    const status = e instanceof Refused ? e.status : 500;
    const reason = e instanceof Error ? e.message : String(e);
    const h = looseHeader(s);
    console.warn('sse: put refused', { ...h, by: agent.agentId, status, reason });
    await audit(auditRow('refused', h, agent.agentId, now, reason));
    await raiseUnhandled({ kind: 'sealed_refused', type: h.kind ?? 'sealed', agentId: agent.agentId, reason, runMode });
    res.status(status).json({ error: status === 500 ? 'could not store the item' : reason });
    return;
  }
  const h = headerOf(s);
  if (unchanged) { res.status(200).json({ status: 'unchanged', sealedId: h.sealedId, version: h.version }); return; }
  console.log('sse: stored', h);
  await audit(auditRow('put', h, agent.agentId, now));
  // The recipient hears through the ordinary exchange path. A dead ping is alerted there; the item stays for a take.
  await deliverSealedReady(h, runMode);
  res.status(200).json({ status: 'stored', sealedId: h.sealedId, version: h.version });
});

/** POST { sealedId }: the recipient collects its item. A `once` item is deleted in the same transaction. */
export const takeSealed = onRequest({ cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const agent = await authenticateRequest(req.headers['x-swarm-api-key'] as string);
  if (!agent) { res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' }); return; }
  const sealedId = String((req.body as { sealedId?: unknown })?.sealedId ?? '');
  const now = new Date();
  const db = getFirestore();
  let item: Sealed | undefined;
  try {
    await db.runTransaction(async tx => {
      const ref = db.collection(COL_SEALED).doc(sealedId.replace(/\//g, '_') || '_');
      const snap = await tx.get(ref);
      const d = snap.exists ? (snap.data() as Sealed & { mode: string }) : undefined;
      const verdict = admitTake(d, agent.agentId, now);
      if (!verdict.ok) throw new Refused(verdict.status, verdict.reason);
      item = { ...headerOf(d!), epk: d!.epk, nonce: d!.nonce, ct: d!.ct, sig: d!.sig };
      if (d!.mode === 'once') tx.delete(ref);
      else tx.update(ref, { lastTakenAt: now.toISOString(), takenAt: snap.get('takenAt') ?? now.toISOString() });
    });
  } catch (e) {
    if (e instanceof Refused) { res.status(e.status).json({ error: 'no such item' }); return; }
    console.error('sse: take failed', { sealedId, by: agent.agentId, err: e instanceof Error ? e.message : String(e) });
    res.status(500).json({ error: 'could not take the item' });
    return;
  }
  await audit(auditRow('take', headerOf(item!), agent.agentId, now));
  res.status(200).json({ sealed: item });
});

/** POST { sealedId }: the sender withdraws its item (e.g. a rotated-away credential). Says nothing about takes. */
export const revokeSealed = onRequest({ cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const agent = await authenticateRequest(req.headers['x-swarm-api-key'] as string);
  if (!agent) { res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' }); return; }
  if (!agent.accessScopes.includes('commands:write')) { res.status(403).json({ error: 'Agent missing commands:write scope' }); return; }
  const sealedId = String((req.body as { sealedId?: unknown })?.sealedId ?? '');
  const db = getFirestore();
  const ref = db.collection(COL_SEALED).doc(sealedId.replace(/\//g, '_') || '_');
  const now = new Date();
  const h = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('from') !== agent.agentId) return null;
    tx.delete(ref);
    return headerOf(snap.data() as Sealed);
  });
  if (!h) { res.status(404).json({ error: 'no such item' }); return; }
  await audit(auditRow('revoke', h, agent.agentId, now));
  res.status(200).json({ status: 'revoked' });
});

/** Is an expired item one that should page? A `once` item nobody took is a send that never arrived. Pure. */
export function expiryPages(d: { mode?: string; takenAt?: string | null; runMode?: string }): boolean {
  return d.mode === 'once' && !d.takenAt && (d.runMode ?? 'production') === 'production';
}

/** Hourly: delete expired items, audit each, and page for a `once` item that expired unread. */
export const sealedSweep = scheduledJob('sealedSweep', { schedule: 'every 60 minutes', timeZone: 'UTC' }, async () => {
  const db = getFirestore();
  const now = new Date();
  const snap = await db.collection(COL_SEALED).where('expiresAt', '<=', now.toISOString()).limit(200).get();
  for (const doc of snap.docs) {
    const d = doc.data() as SealedHeader & { mode?: string; takenAt?: string | null; runMode?: string };
    await doc.ref.delete();
    await audit(auditRow('expired', d, 'exchange', now));
    if (expiryPages(d)) {
      await raiseUnhandled({ kind: 'sealed_expired_unread', type: d.kind, agentId: d.from, reason: `${d.sealedId} to ${d.to} expired unread`, runMode: d.runMode });
    }
  }
});
