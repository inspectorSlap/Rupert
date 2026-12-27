import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  AlarmConfigSchema, DEFAULT_CONFIG, nextPlan, phaseAt, planFor,
  type AlarmConfig, type AlarmState, type ScheduleSlice,
} from '../lib/alarm';
import type { Baseline, OneOff } from '../lib/scheduleV2/types';
import { COLLECTIONS } from '../lib/types';
import { settings } from '../profile/settings';

const DEFAULT_TZ = settings.timezone;
export const alarmDoc = (db: Firestore, id: 'config' | 'state' | 'current') => db.collection(COLLECTIONS.alarm).doc(id);
const scheduleDoc = (db: Firestore) => db.collection(COLLECTIONS.scheduleV2).doc('current');

function schedule(d: FirebaseFirestore.DocumentData = {}): ScheduleSlice {
  return {
    tz: (d.tz as string) ?? DEFAULT_TZ,
    baseline: (d.baseline as Baseline) ?? null,
    oneoffs: (d.oneoffs as OneOff[]) ?? [],
  };
}

function config(raw: FirebaseFirestore.DocumentData | undefined): AlarmConfig {
  const { updatedAt: _updated, ...stored } = raw ?? {};
  const parsed = AlarmConfigSchema.safeParse({ ...DEFAULT_CONFIG, ...stored });
  return parsed.success ? parsed.data : DEFAULT_CONFIG;
}

export async function loadSchedule(db: Firestore): Promise<ScheduleSlice> {
  return schedule((await scheduleDoc(db).get()).data());
}

export async function loadConfig(db: Firestore): Promise<AlarmConfig> {
  return config((await alarmDoc(db, 'config').get()).data());
}

export async function readAlarmContext(db: Firestore, tx: Transaction, now: number) {
  const [settings, calendar, latest, projection] = await Promise.all([
    tx.get(alarmDoc(db, 'config')), tx.get(scheduleDoc(db)),
    tx.get(alarmDoc(db, 'state')), tx.get(alarmDoc(db, 'current')),
  ]);
  const cfg = config(settings.data());
  const sched = schedule(calendar.data());
  const current = projection.data();
  const raw = latest.data() as AlarmState | undefined;
  let state: AlarmState | null = raw ?? null;
  if (raw && !raw.occurrenceId) {
    // Carry forward a legacy date-only tap only when the prior published plan
    // establishes which day's actual ring it belonged to.
    const oldPlan = current?.plan;
    const plan = planFor(cfg, sched, raw.date);
    state = plan && oldPlan?.date === plan.date && oldPlan.ringAt === plan.ringAt && oldPlan.sunriseAt === plan.sunriseAt
      ? { ...raw, occurrenceId: plan.occurrenceId } : null;
  }
  const consideredTimes = [current?.computedAtMs, state?.lastStepAt, state?.lastActionAt]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return { config: cfg, sched, state, current, now: Math.max(now, ...consideredTimes) };
}

/** Read-only admission check for lower-priority room operations and test restoration. */
export async function isRealAlarmActive(db: Firestore, tx: Transaction, now: number): Promise<boolean> {
  const current = await readAlarmContext(db, tx, now);
  const plan = nextPlan(current.config, current.sched, current.now, current.state);
  const phase = phaseAt(plan, current.state, current.now);
  return phase === 'sunrise' || phase === 'ringing' || phase === 'snoozed';
}

/**
 * How long a test may sit in `restoring` before it stops holding the room. Past this (or once a real
 * alarm has driven the lights, see alarmTest.ts sweepAbandonedTest) the test is abandoned and logged,
 * never restored later over the alarm's lights.
 */
export const TEST_RESTORE_LIMIT_MS = 10 * 60_000;
