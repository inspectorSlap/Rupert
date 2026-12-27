// When the house last called, so RupertHome's health can say the Pi has gone quiet.
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { COL } from '../firestore/collections';

/** The Pi polls about every minute; one write per this long is plenty for a 15-minute health report. */
export const CONTACT_WRITE_MS = 5 * 60_000;
const CURRENT = 'current';
const lastWrite = new Map<string, number>();

export async function noteContact(db: Firestore, home: string, nowMs: number): Promise<void> {
  if (nowMs - (lastWrite.get(home) ?? 0) < CONTACT_WRITE_MS) return;
  lastWrite.set(home, nowMs);
  await db.collection(COL.houseContact).doc(CURRENT).set({ home, at: Timestamp.fromMillis(nowMs) });
}

export async function lastContactMs(db: Firestore): Promise<number | null> {
  const at = (await db.collection(COL.houseContact).doc(CURRENT).get()).get('at');
  return at instanceof Timestamp ? at.toMillis() : null;
}
