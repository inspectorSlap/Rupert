import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export type Lane = 'fast' | 'long';
export type LongStatus = 'queued' | 'running' | 'done' | 'failed';

export const LANE_TIMEOUT_S: Record<Lane, number> = { fast: 120, long: 540 };
export const LONG_MAX_ATTEMPTS = 5;   // the brief used to retry every tick forever; 5 tries (~10 min of retries) then it stays failed, loudly

export function laneFor(item: { payload?: Record<string, any> | null; lane?: Lane }): Lane {
  if (item.lane === 'fast' || item.lane === 'long') return item.lane;
  if (item.payload?.event === 'lens_quality') return 'long';
  return item.payload?.event === 'wake_detected' ? 'long' : 'fast';
}

export const wakeItemId = (sessionDate: string) => `wake-${sessionDate}`;

export const lensQualityItemId = (sessionDate: string) => `lens-quality-${sessionDate}`;

export function shouldDispatchLong(before: any | null, after: any | null): boolean {
  if (!after || laneFor(after) !== 'long' || after.status !== 'queued') return false;
  return before?.status !== 'queued';
}

export function longRetryAction(item: { status?: LongStatus; attempts?: number; leaseUntilMs?: number | null }, nowMs: number): 'requeue' | 'give-up' | 'leave' {
  const attempts = item.attempts ?? 0;
  const stale = item.status === 'running' && item.leaseUntilMs != null && nowMs > item.leaseUntilMs;
  if (item.status !== 'failed' && !stale) return 'leave';
  return attempts < LONG_MAX_ATTEMPTS ? 'requeue' : (item.status === 'failed' ? 'leave' : 'give-up');
}

const FAST_LEASE_ID = 'lane-fast-drain';

export async function takeFastLease(holder: string): Promise<boolean> {
  const ref = db.collection(COL.locks).doc(FAST_LEASE_ID);
  return db.runTransaction(async tx => {
    const s = await tx.get(ref);
    const until = s.get('leaseUntil')?.toMillis?.() ?? 0;
    if (s.exists && until > Date.now()) return false;
    tx.set(ref, { holder, leaseUntil: admin.firestore.Timestamp.fromMillis(Date.now() + LANE_TIMEOUT_S.fast * 1000) });
    return true;
  });
}

export async function releaseFastLease(holder: string): Promise<void> {
  const ref = db.collection(COL.locks).doc(FAST_LEASE_ID);
  await db.runTransaction(async tx => {
    const s = await tx.get(ref);
    if (s.get('holder') === holder) tx.delete(ref);
  }).catch(e => logger.warn('lanes: fast lease release failed (expires on its own)', { err: e?.message }));
}

export async function claimLongItem(id: string): Promise<{ attempt: number; data: any } | null> {
  const ref = db.collection(COL.tick_queue).doc(id);
  return db.runTransaction(async tx => {
    const s = await tx.get(ref);
    if (!s.exists || s.get('status') !== 'queued') return null;
    const attempt = (s.get('attempts') ?? 0) + 1;
    tx.update(ref, {
      status: 'running', attempts: attempt, startedAt: admin.firestore.FieldValue.serverTimestamp(),
      leaseUntil: admin.firestore.Timestamp.fromMillis(Date.now() + LANE_TIMEOUT_S.long * 1000),
    });
    return { attempt, data: s.data() };
  });
}

export async function settleLongItem(id: string, outcome: { ok: true; result?: Record<string, any> } | { ok: false; error: string }): Promise<void> {
  const ref = db.collection(COL.tick_queue).doc(id);
  if (outcome.ok) {
    await ref.update({ status: 'done', processed: true, processedAt: admin.firestore.FieldValue.serverTimestamp(), result: outcome.result ?? null, error: null });
  } else {
    await ref.update({ status: 'failed', error: outcome.error.slice(0, 500), failedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
}

export async function sweepLongLane(nowMs = Date.now()): Promise<{ requeued: number; gaveUp: number }> {
  const snap = await db.collection(COL.tick_queue).where('lane', '==', 'long').where('processed', '==', false).get();
  let requeued = 0, gaveUp = 0;
  for (const d of snap.docs) {
    const action = longRetryAction({ status: d.get('status'), attempts: d.get('attempts'), leaseUntilMs: d.get('leaseUntil')?.toMillis?.() ?? null }, nowMs);
    if (action === 'requeue') {
      await d.ref.update({ status: 'queued', retriedAt: admin.firestore.FieldValue.serverTimestamp() });
      requeued++;
    } else if (action === 'give-up') {
      await d.ref.update({ status: 'failed', error: `worker did not finish within ${LANE_TIMEOUT_S.long}s on the last attempt` });
      gaveUp++;
    }
  }
  if (requeued || gaveUp) logger.warn('lanes: long-lane retry sweep', { requeued, gaveUp });
  return { requeued, gaveUp };
}
