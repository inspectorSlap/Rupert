import { createHash } from 'crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import type { AgentRegistration } from './types';

// Single canonical definition — import from here instead of redeclaring in each file.
export const SWARM_ADMIN_KEY = defineSecret('SWARM_ADMIN_KEY');

export type KeyUsed = 'current' | 'previous';

/**
 * Which of an agent's keys a hash is (keys.ts rotates them): its current key, or the key it replaced while that
 * key's grace lasts. A pending key is NOT accepted here: it only becomes usable once the agent confirms it.
 */
export function keyMatch(reg: Pick<AgentRegistration, 'apiKeyHash' | 'previousKeyHash' | 'previousKeyValidUntil'>, hash: string, nowMs: number): KeyUsed | null {
  if (reg.apiKeyHash === hash) return 'current';
  if (reg.previousKeyHash && reg.previousKeyHash === hash && reg.previousKeyValidUntil && Date.parse(reg.previousKeyValidUntil) > nowMs) return 'previous';
  return null;
}

/** The agent a key belongs to, and whether it is the current key or a replaced one still in its grace. */
export async function authenticateKey(apiKey: string | undefined): Promise<{ agent: AgentRegistration; keyUsed: KeyUsed } | null> {
  const key = String(apiKey ?? '').trim();
  if (!key) return null;
  const hash = hashApiKey(key);
  const agents = getFirestore().collection('agents');
  for (const field of ['apiKeyHash', 'previousKeyHash'] as const) {
    const snap = await agents.where(field, '==', hash).limit(1).get();
    if (snap.empty) continue;
    const agent = snap.docs[0]!.data() as AgentRegistration;
    const used = keyMatch(agent, hash, Date.now());
    if (used) return { agent, keyUsed: used };
  }
  return null;
}

export async function authenticateRequest(apiKey: string | undefined): Promise<AgentRegistration | null> {
  return (await authenticateKey(apiKey))?.agent ?? null;
}

export function hashApiKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}
