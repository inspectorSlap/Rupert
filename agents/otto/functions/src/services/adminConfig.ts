/**
 * Admin schedule editor core — read/write Otto's `routine/current` and the day-window
 * block of `appConfig/kiosk`. Pure (db, input, now) so it's unit-testable; the
 * onRequest boundary (admin/adminApi.ts) handles auth + transport.
 *
 * `routine` is a FULL replace of routine/current (the client edits the doc it
 * fetched); `schedule` is MERGED into appConfig/kiosk so other config is untouched.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, SINGLETON_IDS } from '../lib/types';
import type { SetConfigInput } from '../lib/routineSchema';
import { settings } from '../profile/settings';

const DEFAULT_TZ = settings.timezone;
const DEFAULT_SCHEDULE = { ...settings.dayWindows, nightStart: null as string | null };

export interface OttoConfig {
  routine: { tz: string; week: Record<string, unknown[]>; overrides: Record<string, unknown> };
  schedule: typeof DEFAULT_SCHEDULE;
  updatedAt: string | null;
}

/** Current routine + day-windows, shaped for the PWA form to load. */
export async function getConfigCore(db: Firestore): Promise<OttoConfig> {
  const [routineSnap, appSnap] = await Promise.all([
    db.collection(COLLECTIONS.routine).doc(SINGLETON_IDS.routine).get(),
    db.collection(COLLECTIONS.appConfig).doc(SINGLETON_IDS.appConfig).get(),
  ]);
  const r = (routineSnap.data() ?? {}) as Record<string, unknown>;
  const a = (appSnap.data() ?? {}) as Record<string, unknown>;
  const updatedAt = r.updatedAt as { toDate?: () => Date } | undefined;
  return {
    routine: {
      tz: (r.tz as string) ?? DEFAULT_TZ,
      week: (r.week as Record<string, unknown[]>) ?? {},
      overrides: (r.overrides as Record<string, unknown>) ?? {},
    },
    schedule: {
      wake: (a.wake as string) ?? DEFAULT_SCHEDULE.wake,
      bedtime: (a.bedtime as string) ?? DEFAULT_SCHEDULE.bedtime,
      nightStart: (a.nightStart as string | null) ?? DEFAULT_SCHEDULE.nightStart,
      schoolStart: (a.schoolStart as string) ?? DEFAULT_SCHEDULE.schoolStart,
      schoolEnd: (a.schoolEnd as string) ?? DEFAULT_SCHEDULE.schoolEnd,
    },
    updatedAt: updatedAt?.toDate ? updatedAt.toDate().toISOString() : null,
  };
}

export interface SetConfigResult {
  ok: true;
  wrote: Array<'routine' | 'schedule'>;
}

/** Write routine and/or schedule atomically (a batch). Returns which keys were written. */
export async function setConfigCore(db: Firestore, input: SetConfigInput): Promise<SetConfigResult> {
  const batch = db.batch();
  const wrote: Array<'routine' | 'schedule'> = [];

  if (input.routine) {
    // Preserve the existing tz when the client doesn't send one (a full replace otherwise).
    let tz = input.routine.tz;
    if (!tz) {
      const snap = await db.collection(COLLECTIONS.routine).doc(SINGLETON_IDS.routine).get();
      tz = ((snap.data() as Record<string, unknown> | undefined)?.tz as string) ?? DEFAULT_TZ;
    }
    const ref = db.collection(COLLECTIONS.routine).doc(SINGLETON_IDS.routine);
    batch.set(ref, {
      tz,
      week: input.routine.week,
      overrides: input.routine.overrides ?? {},
      updatedAt: FieldValue.serverTimestamp(),
    });
    wrote.push('routine');
  }

  if (input.schedule) {
    const ref = db.collection(COLLECTIONS.appConfig).doc(SINGLETON_IDS.appConfig);
    batch.set(ref, input.schedule, { merge: true });
    wrote.push('schedule');
  }

  await batch.commit();
  return { ok: true, wrote };
}
