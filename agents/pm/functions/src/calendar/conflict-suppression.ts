import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { CalendarEvent } from './reader';

const COLLECTION = 'pmConflictSuppressions';

function _eventKey(event: CalendarEvent): string {
  return event.recurringEventId ?? event.id;
}

export function buildSuppressionPairKey(eventA: CalendarEvent, eventB: CalendarEvent): string {
  return [_eventKey(eventA), _eventKey(eventB)].sort().join('|');
}

export async function isConflictSuppressed(eventA: CalendarEvent, eventB: CalendarEvent): Promise<boolean> {
  const pairKey = buildSuppressionPairKey(eventA, eventB);
  try {
    const doc = await db.collection(COLLECTION).doc(pairKey).get();
    return doc.exists;
  } catch (err: any) {
    logger.warn('conflictSuppression.isConflictSuppressed: read failed — assuming not suppressed', {
      pairKey, err: err?.message,
    });
    return false;
  }
}

export interface SuppressionRecord {
  pairKey:     string;
  keyA:        string;
  keyB:        string;
  labelA:      string;
  labelB:      string;
  createdAt:   admin.firestore.Timestamp;
}

export async function listSuppressions(): Promise<SuppressionRecord[]> {
  const snap = await db.collection(COLLECTION).orderBy('createdAt', 'desc').get();
  return snap.docs.map(d => d.data() as SuppressionRecord);
}

export async function suppressConflict(eventA: CalendarEvent, eventB: CalendarEvent): Promise<string> {
  const keyA = _eventKey(eventA);
  const keyB = _eventKey(eventB);
  const [first, second, firstLabel, secondLabel] = keyA <= keyB
    ? [keyA, keyB, eventA.title, eventB.title]
    : [keyB, keyA, eventB.title, eventA.title];
  const pairKey = `${first}|${second}`;

  await db.collection(COLLECTION).doc(pairKey).set({
    pairKey,
    keyA:      first,
    keyB:      second,
    labelA:    firstLabel,
    labelB:    secondLabel,
    createdAt: admin.firestore.Timestamp.now(),
  });
  logger.info('conflictSuppression: pair silenced', { pairKey, labelA: firstLabel, labelB: secondLabel });
  return pairKey;
}

export async function unsuppressConflict(pairKey: string): Promise<boolean> {
  const ref = db.collection(COLLECTION).doc(pairKey);
  const doc = await ref.get();
  if (!doc.exists) return false;
  await ref.delete();
  logger.info('conflictSuppression: pair unsilenced', { pairKey });
  return true;
}
