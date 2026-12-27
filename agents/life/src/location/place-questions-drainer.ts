import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { deliver } from '../comms/deliver';
import { CODE } from '../comms/made-by';

const WAITING_LIMIT = 200;

export function isWaitingForHome(x: Record<string, any>, nowMs: number): boolean {
  const expiresMs = (x.expiresAt as admin.firestore.Timestamp | undefined)?.toMillis?.() ?? null;
  return x.status === 'pending' && x.askWhenHome === true && x.deliveredAt == null && (expiresMs == null || expiresMs > nowMs);
}

async function claimQuestion(requestId: string): Promise<boolean> {
  const ref = db.collection(COL.pendingPlaceConfirmations).doc(requestId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const x = snap.data() as Record<string, any>;
    if (x.status !== 'pending' || x.deliveredAt != null) return false;
    tx.update(ref, { deliveredAt: admin.firestore.FieldValue.serverTimestamp() });
    return true;
  });
}

export async function drainPlaceQuestionsAtArrival(nowMs: number): Promise<number> {
  let waiting: { requestId: string; question: string }[];
  try {
    const snap = await db.collection(COL.pendingPlaceConfirmations)
      .where('status', '==', 'pending')
      .where('askWhenHome', '==', true)
      .limit(WAITING_LIMIT)
      .get();
    waiting = snap.docs
      .filter((d) => isWaitingForHome(d.data() as Record<string, any>, nowMs))
      .map((d) => ({ requestId: d.id, question: String((d.data() as Record<string, any>).question ?? '') }));
  } catch (err: any) {
    logger.warn('drainPlaceQuestionsAtArrival: query failed — no questions delivered', { err: err?.message });
    return 0;
  }

  let delivered = 0;
  for (const q of waiting) {
    try {
      if (!(await claimQuestion(q.requestId))) continue;
      await deliver({
        madeBy: CODE,
        source: 'place-questions',
        title:  'Where were you?',
        body:   q.question,
        route:  'home',
        grounding: { requestId: q.requestId },
      });
      delivered++;
    } catch (err: any) {
      logger.warn('drainPlaceQuestionsAtArrival: question failed — the rest of the batch continues', { requestId: q.requestId, err: err?.message });
    }
  }
  return delivered;
}
