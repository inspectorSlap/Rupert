// Agent key rotation.
//
// Until now every agent had one static key, compared by hash and never rotated; PM's May key sat in a handoff doc.
// Now each agent rotates its own key, on Secret Manager's own rotation schedule (no clock in our code), in two
// phases so a crash halfway can never lock it out:
//
//   1. rotateKey   (authenticated with the agent's CURRENT key): the SE mints a new key, and a new webhook secret
//                  if the agent has a webhook, and keeps their hashes as PENDING. Nothing changes for live traffic.
//   2. the agent stores both in its own Secret Manager.
//   3. confirmKey  (authenticated with the NEW key): the SE promotes pending to current. The old key stays valid as
//                  PREVIOUS for the grace window, so instances still holding it keep working until they re-read.
//                  The SE starts sending the new webhook secret; the agent accepts its latest and previous version.
//
// If the agent never confirms, the pending key is simply never used; the next rotation replaces it. Only the current
// key may rotate (never a previous one), and an admin can drop a previous key at once (revokePreviousKey).
import { createHash, randomBytes } from 'crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { authenticateKey, hashApiKey, SWARM_ADMIN_KEY } from './auth';
import type { AgentRegistration } from './types';

/** How long a replaced key keeps working. config/keys.graceHours overrides it without a deploy. */
export const DEFAULT_GRACE_HOURS = 48;
const MIN_GRACE_HOURS = 1;

export function mintSecret(): string {
  return randomBytes(32).toString('base64url');
}

export interface RotationPlan {
  /** Returned to the agent once, never stored. */
  apiKey: string;
  webhookSecret: string | null;
  /** Written to the agent's registration. */
  update: Pick<AgentRegistration, 'pendingKeyHash' | 'pendingWebhookSecret' | 'pendingSince'>;
}

/** Phase 1: a pending key (and webhook secret, when the agent has a webhook). Live auth is untouched. */
export function planRotation(reg: AgentRegistration, nowIso: string, mint: () => string = mintSecret): RotationPlan {
  const apiKey = mint();
  const webhookSecret = reg.webhookUrl ? mint() : null;
  return {
    apiKey,
    webhookSecret,
    update: { pendingKeyHash: hashApiKey(apiKey), pendingWebhookSecret: webhookSecret, pendingSince: nowIso },
  };
}

/** Phase 3: pending becomes current; the replaced key stays valid as previous until `graceHours` from now. */
export function planConfirm(reg: AgentRegistration, nowMs: number, graceHours: number): Partial<AgentRegistration> {
  if (!reg.pendingKeyHash) throw new Error('no pending key to confirm');
  const hours = Math.max(MIN_GRACE_HOURS, Number.isFinite(graceHours) ? graceHours : DEFAULT_GRACE_HOURS);
  const update: Partial<AgentRegistration> = {
    apiKeyHash: reg.pendingKeyHash,
    previousKeyHash: reg.apiKeyHash,
    previousKeyValidUntil: new Date(nowMs + hours * 3_600_000).toISOString(),
    pendingKeyHash: null,
    pendingWebhookSecret: null,
    pendingSince: null,
    keyRotatedAt: new Date(nowMs).toISOString(),
  };
  if (reg.pendingWebhookSecret) update.webhookSecret = reg.pendingWebhookSecret;
  return update;
}

async function graceHours(): Promise<number> {
  const snap = await getFirestore().doc('config/keys').get();
  const v = Number(snap.data()?.graceHours);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_GRACE_HOURS;
}

export const rotateKey = onRequest({ cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const auth = await authenticateKey(req.headers['x-swarm-api-key'] as string);
  if (!auth) { res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' }); return; }
  if (auth.keyUsed !== 'current') { res.status(403).json({ error: 'only the current key can rotate; this one has been replaced' }); return; }
  const plan = planRotation(auth.agent, new Date().toISOString());
  await getFirestore().collection('agents').doc(auth.agent.agentId).set(plan.update, { merge: true });
  // The new values leave the SE once, in this response; only their hash (and the webhook secret the SE must send) is kept.
  res.status(200).json({ ok: true, agentId: auth.agent.agentId, apiKey: plan.apiKey, webhookSecret: plan.webhookSecret, confirmWith: 'POST confirmKey with x-swarm-api-key set to the new key' });
});

export const confirmKey = onRequest({ cors: false }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const key = String(req.headers['x-swarm-api-key'] ?? '').trim();
  if (!key) { res.status(401).json({ error: 'Missing x-swarm-api-key (the new key)' }); return; }
  const snap = await getFirestore().collection('agents').where('pendingKeyHash', '==', hashApiKey(key)).limit(1).get();
  if (snap.empty) {
    // Already confirmed (a retry after a lost response) is success, not an error.
    const live = await authenticateKey(key);
    if (live?.keyUsed === 'current') { res.status(200).json({ ok: true, agentId: live.agent.agentId, already: true }); return; }
    res.status(401).json({ error: 'not a pending key' });
    return;
  }
  const reg = snap.docs[0]!.data() as AgentRegistration;
  const update = planConfirm(reg, Date.now(), await graceHours());
  await snap.docs[0]!.ref.set(update, { merge: true });
  res.status(200).json({ ok: true, agentId: reg.agentId, previousValidUntil: update.previousKeyValidUntil });
});

/** Admin: end a replaced key's grace now (a leak, or a rotation done because of one). */
export const revokePreviousKey = onRequest({ cors: false, secrets: [SWARM_ADMIN_KEY] }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const adminKey = req.headers['x-admin-key'] as string;
  if (!adminKey || adminKey.trim() !== SWARM_ADMIN_KEY.value().trim()) { res.status(401).json({ error: 'Invalid or missing x-admin-key' }); return; }
  const agentId = String((req.body as { agentId?: string })?.agentId ?? '');
  if (!agentId) { res.status(400).json({ error: 'agentId required' }); return; }
  await getFirestore().collection('agents').doc(agentId).set({ previousKeyHash: null, previousKeyValidUntil: null }, { merge: true });
  res.status(200).json({ ok: true, agentId });
});

/** For tests: the hash the SE stores, so a test never needs a real key. */
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
