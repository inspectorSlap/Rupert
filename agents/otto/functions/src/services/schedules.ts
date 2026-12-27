import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  COLLECTIONS,
  SINGLETON_IDS,
  type Checklist,
  type ChecklistRun,
  type Reminder,
} from '../lib/types';
import { firedInWindow } from '../lib/schedule';
import { localDateString } from '../lib/time';
import { relockExpiredGates } from '../lib/gates';

// Persistent watermark so the evaluator is gap-free and idempotent across ticks,
// cold starts, and brief downtime. Internal collection (clients denied by rules).
export const WATERMARK = { collection: 'system', doc: 'scheduler' } as const;
const DEFAULT_LOOKBACK_MS = 90 * 1000; // first-ever run has no watermark
const MAX_LOOKBACK_MS = 60 * 60 * 1000; // cap catch-up after long downtime
export const STALE_HEARTBEAT_MS = 3 * 60 * 1000; // >3 min stale → offline

export interface EvaluateResult {
  windowStart: string;
  windowEnd: string;
  activated: string[];
  deactivated: string[];
  runsCreated: string[];
  remindersFired: string[];
  gatesRelocked: string[];
  deviceOnline: boolean | null;
}

/**
 * Core of the `evaluateSchedules` cron (runs every minute). Takes (db, now) so
 * it is deterministic and emulator-testable. In the window (lastEval, now]:
 *   • activate any checklist whose RRULE fired (+ create its run), and
 *     deactivate a checklist whose activation is from a previous local day;
 *   • fire reminders (recurring rrule, one-shot `at`, or snooze expiry);
 *   • re-lock gates past their autoLockAt;
 *   • derive deviceState.online from heartbeat age.
 * RRULE expansion is DST-correct (see lib/schedule.ts, unit-tested).
 */
export async function evaluateSchedulesCore(db: Firestore, now: Date): Promise<EvaluateResult> {
  // 1 — resolve the evaluation window from the watermark.
  const wmRef = db.collection(WATERMARK.collection).doc(WATERMARK.doc);
  const wmSnap = await wmRef.get();
  const wmRaw = wmSnap.exists ? (wmSnap.data()?.lastEvaluatedAt as Timestamp | undefined) : undefined;
  let lastEval = wmRaw ? wmRaw.toDate() : new Date(now.getTime() - DEFAULT_LOOKBACK_MS);
  const earliest = new Date(now.getTime() - MAX_LOOKBACK_MS);
  if (lastEval < earliest) lastEval = earliest;
  if (lastEval >= now) lastEval = new Date(now.getTime() - 1); // guard clock skew

  const result: EvaluateResult = {
    windowStart: lastEval.toISOString(),
    windowEnd: now.toISOString(),
    activated: [],
    deactivated: [],
    runsCreated: [],
    remindersFired: [],
    gatesRelocked: [],
    deviceOnline: null,
  };

  // 2 — checklists: activate on fire (+ create run), else deactivate if stale.
  const checklists = await db.collection(COLLECTIONS.checklists).get();
  for (const snap of checklists.docs) {
    const cl = snap.data() as Checklist;
    const fired = firedInWindow(cl.schedule, lastEval, now);
    if (fired) {
      const date = localDateString(fired, cl.schedule.tz);
      await snap.ref.set({ active: true, activatedAt: Timestamp.fromDate(fired) }, { merge: true });
      result.activated.push(snap.id);

      const runId = `${snap.id}_${date}`;
      const runRef = db.collection(COLLECTIONS.checklistRuns).doc(runId);
      if (!(await runRef.get()).exists) {
        const run: ChecklistRun = {
          checklistId: snap.id,
          date,
          completedItems: [],
          completedAt: null,
          onTime: false,
        };
        await runRef.set(run);
        result.runsCreated.push(runId);
      }
    } else if (cl.active && cl.activatedAt) {
      const activatedDate = localDateString(cl.activatedAt.toDate(), cl.schedule.tz);
      if (localDateString(now, cl.schedule.tz) !== activatedDate) {
        await snap.ref.set({ active: false }, { merge: true });
        result.deactivated.push(snap.id);
      }
    }
  }

  // 3 — reminders: fire on occurrence, one-shot, or snooze expiry.
  const reminders = await db.collection(COLLECTIONS.reminders).get();
  for (const snap of reminders.docs) {
    const rem = snap.data() as Reminder;
    let shouldFire = false;

    if (
      rem.state === 'snoozed' &&
      rem.snoozedUntil &&
      rem.snoozedUntil.toDate() > lastEval &&
      rem.snoozedUntil.toDate() <= now
    ) {
      shouldFire = true;
    }
    if ('rrule' in rem.schedule) {
      if (firedInWindow(rem.schedule, lastEval, now)) shouldFire = true;
    } else {
      const at = rem.schedule.at.toDate();
      if (at > lastEval && at <= now) shouldFire = true;
    }

    if (shouldFire && rem.state !== 'firing') {
      await snap.ref.set({ state: 'firing', snoozedUntil: null }, { merge: true });
      result.remindersFired.push(snap.id);
    }
  }

  // 4 — gates: re-lock expired.
  result.gatesRelocked = await relockExpiredGates(db, now);

  // 5 — device liveness derived from heartbeat age.
  const dsRef = db.collection(COLLECTIONS.deviceState).doc(SINGLETON_IDS.deviceState);
  const dsSnap = await dsRef.get();
  if (dsSnap.exists) {
    const hb = dsSnap.data()?.lastHeartbeat as Timestamp | undefined;
    const online = !!hb && now.getTime() - hb.toDate().getTime() <= STALE_HEARTBEAT_MS;
    result.deviceOnline = online;
    await dsRef.set({ online }, { merge: true });
  }

  // 6 — advance the watermark.
  await wmRef.set({ lastEvaluatedAt: Timestamp.fromDate(now) }, { merge: true });
  return result;
}
