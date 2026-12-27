import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { AGENTS, type AgentId } from './sse';

/** SEALED_READY's payload, as the exchange builds it from the stored header. Pure: null unless it's well formed. */
export function readyHeaderOf(p: Record<string, unknown> | undefined, fromAgentId?: string) {
  const s = (k: string) => (typeof p?.[k] === 'string' ? (p[k] as string) : '');
  const h = { sealedId: s('sealedId'), kind: s('kind'), from: s('from') as AgentId, version: Number(p?.version), expiresAt: s('expiresAt') };
  if (!h.sealedId || !h.kind || !AGENTS.includes(h.from) || !Number.isInteger(h.version) || !h.expiresAt) return null;
  if (fromAgentId && fromAgentId !== h.from) return null;   // the exchange names the item's sender on delivery
  return h;
}

export async function onSealedReady(payload: Record<string, unknown> | undefined, fromAgentId?: string): Promise<{ ok: boolean; error?: string }> {
  const h = readyHeaderOf(payload, fromAgentId);
  if (!h) return { ok: false, error: 'SEALED_READY payload is malformed' };
  await db.collection(COL.sealedNotes).doc(h.sealedId.replace(/\//g, '_')).set({ ...h, notedAt: new Date().toISOString() });
  logger.info('sse: sealed item ready', h);
  return { ok: true };
}
