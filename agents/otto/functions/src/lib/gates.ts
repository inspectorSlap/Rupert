import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, type GateUnlockedBy } from './types';

/**
 * The gate engine — the ONLY sanctioned writer of the `gates` collection
 * (ESLint DOOR 2). Centralizes unlock/lock so the audit story and the
 * linked-checklist invariant live in one place.
 */

/** Unlock a gate, recording who/why and an optional auto-relock time. */
export async function unlockGate(
  db: Firestore,
  gateId: string,
  by: GateUnlockedBy,
  autoLockAt: Timestamp | null = null,
): Promise<void> {
  await db
    .collection(COLLECTIONS.gates)
    .doc(gateId)
    .set({ unlocked: true, unlockedBy: by, autoLockAt }, { merge: true });
}

/** Lock a gate and clear any pending auto-lock. */
export async function lockGate(db: Firestore, gateId: string): Promise<void> {
  await db
    .collection(COLLECTIONS.gates)
    .doc(gateId)
    .set({ unlocked: false, autoLockAt: null }, { merge: true });
}

/**
 * Re-lock every currently-unlocked gate whose autoLockAt has passed. Gates with
 * a null autoLockAt (unlocked indefinitely) are left alone. Returns the ids
 * re-locked. Called each minute by evaluateSchedules.
 */
export async function relockExpiredGates(db: Firestore, now: Date): Promise<string[]> {
  const snap = await db
    .collection(COLLECTIONS.gates)
    .where('unlocked', '==', true)
    .where('autoLockAt', '<=', Timestamp.fromDate(now))
    .get();

  const relocked: string[] = [];
  for (const docSnap of snap.docs) {
    await docSnap.ref.set({ unlocked: false, autoLockAt: null }, { merge: true });
    relocked.push(docSnap.id);
  }
  return relocked;
}
