import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  COLLECTIONS,
  type Checklist,
  type ChecklistRun,
  type CompleteItemInput,
} from '../lib/types';
import { ServiceError } from '../lib/errors';
import { isOnTime, isRunComplete, isValidItem, withCompletedItem } from '../lib/completion';
import { localDateString } from '../lib/time';
import { unlockGate } from '../lib/gates';

export interface CompleteItemResult {
  runId: string;
  completedItems: string[];
  complete: boolean;
  /** gateId unlocked by THIS call (null if none / already complete). */
  unlockedGateId: string | null;
  /** true if the run was already complete before this call (idempotent replay). */
  alreadyComplete: boolean;
}

/**
 * Core of the `completeItem` callable — takes (db, input, now) so it is fully
 * testable against the emulator with an injected clock. Idempotent: re-sending
 * the same item is a no-op; completing an already-complete run never re-fires
 * the gate (completeItem).
 *
 * The run id is deterministic — `${checklistId}_${activationDate}` — so the
 * evaluator and the device converge on the same document (no duplicate runs).
 */
export async function completeItemCore(
  db: Firestore,
  input: CompleteItemInput,
  now: Date,
): Promise<CompleteItemResult> {
  const clRef = db.collection(COLLECTIONS.checklists).doc(input.checklistId);
  const clSnap = await clRef.get();
  if (!clSnap.exists) {
    throw new ServiceError('not-found', `Checklist "${input.checklistId}" not found.`);
  }
  const checklist = clSnap.data() as Checklist;
  if (!isValidItem(checklist.items, input.itemId)) {
    throw new ServiceError('invalid-argument', `Item "${input.itemId}" is not part of this checklist.`);
  }

  const tz = checklist.schedule.tz;
  const activationInstant = checklist.activatedAt ? checklist.activatedAt.toDate() : now;
  const date = localDateString(activationInstant, tz);
  const runId = `${input.checklistId}_${date}`;
  const runRef = db.collection(COLLECTIONS.checklistRuns).doc(runId);

  const tx = await db.runTransaction(async (t) => {
    const runSnap = await t.get(runRef);
    const existing = runSnap.exists ? (runSnap.data() as ChecklistRun) : null;
    const wasComplete = existing?.completedAt != null;

    const nextItems = withCompletedItem(existing?.completedItems ?? [], input.itemId);
    const complete = isRunComplete(checklist.items, nextItems);

    let completedAt: Timestamp | null = existing?.completedAt ?? null;
    let onTime = existing?.onTime ?? false;
    if (complete && completedAt === null) {
      completedAt = Timestamp.fromDate(now);
      onTime = isOnTime(now, date, tz);
    }

    const run: ChecklistRun = {
      checklistId: input.checklistId,
      date,
      completedItems: nextItems,
      completedAt,
      onTime,
    };
    t.set(runRef, run, { merge: true });
    return { nextItems, complete, wasComplete };
  });

  // Gate unlock happens once, on the transition to complete, and is delegated to
  // the gate engine (DOOR 2). Idempotent replays (wasComplete) never re-fire it.
  let unlockedGateId: string | null = null;
  if (tx.complete && !tx.wasComplete && checklist.gateOnComplete) {
    await unlockGate(db, checklist.gateOnComplete, 'checklist');
    unlockedGateId = checklist.gateOnComplete;
  }

  return {
    runId,
    completedItems: tx.nextItems,
    complete: tx.complete,
    unlockedGateId,
    alreadyComplete: tx.wasComplete,
  };
}
