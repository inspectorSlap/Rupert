import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { flush } from '../platform/flush-context';
import type { SignalOutputs } from '../signals/value';

export const lifeWriteDoc = 'otto-life-write';

export async function recordLifeWrite(revision: number | undefined, at = new Date().toISOString()): Promise<void> {
  if (flush.suppress('household.lifeWrite', { revision })) return;
  try {
    await db.collection(COL.householdState).doc(lifeWriteDoc).set({ revision: typeof revision === 'number' ? revision : null, at });
  } catch (e: any) {
    logger.warn('household: could not record Life\'s write to Otto', { revision, err: e?.message ?? String(e) });
  }
}

export function dryRunDay(date: string): SignalOutputs['household'] | null {
  return flush.active()?.scratch?.household?.[date] ?? null;
}
export function keepDryRunDay(date: string, value: SignalOutputs['household']): void {
  const ctx = flush.active();
  if (!ctx) return;
  (ctx.scratch.household ??= {})[date] = value;
}
