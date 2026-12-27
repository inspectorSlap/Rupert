import { db } from '../../firestore/admin';
import { RAW } from '../raw-collections';
import { localDate, localMoment } from '../../utils/date';
import { TIME, WAKE_DEFAULTS, WakeSource, type WakeLook, type WakeSettings } from './source';
import { PHONE_STEP_ORIGINS, phoneStepsSince, wakeFires, type StepRecord } from './steps';

const timeOr = (v: string, otherwise: string) => (TIME.test(v) ? v : otherwise);

/** No sleep tracker: the first steps on the phone after a time of day you choose. */
export class FirstSteps extends WakeSource {
  readonly id = 'first-steps';
  readonly name = 'First steps of the day on the phone';
  readonly uses = ['wakeEarliest', 'fireStepThreshold'] as const;
  override readonly needsPhoneSteps = true;

  async look(day: string, now: Date, s: WakeSettings): Promise<WakeLook> {
    if (day !== localDate(now.getTime())) return { up: false, endedAt: null, reason: 'only today counts without a sleep record' };
    const from = localMoment(day, timeOr(s.wakeEarliest, WAKE_DEFAULTS.wakeEarliest));
    const recDoc = (await db.collection(RAW.phoneStepRecords).doc(day).get()).data() as any;
    const records: StepRecord[] = Array.isArray(recDoc?.records) ? recDoc.records : [];
    const steps = phoneStepsSince(records, PHONE_STEP_ORIGINS, from);
    if (!wakeFires({ phoneStepsSinceReset: steps, floor: s.fireStepThreshold })) return { up: false, endedAt: null, reason: `phone steps since ${s.wakeEarliest} = ${steps} < ${s.fireStepThreshold}` };
    return { up: true, endedAt: now.toISOString(), steps, via: 'first-steps', reason: `${steps} phone steps since ${s.wakeEarliest}`, from: [`${RAW.phoneStepRecords}/${day}`], sources: ['android_bridge'] };
  }
}

/** How long after its time a missed clock still counts: after an outage yes, when it is switched on in the evening no. */
export const CLOCK_WINDOW_MS = 4 * 3600_000;

/** A time of day, with no device at all. */
export class Clock extends WakeSource {
  readonly id = 'clock';
  readonly name = 'At a set time';
  readonly uses = ['wakeAt'] as const;

  async look(day: string, now: Date, s: WakeSettings): Promise<WakeLook> {
    const time = timeOr(s.wakeAt, WAKE_DEFAULTS.wakeAt);
    const at = localMoment(day, time);
    const late = now.getTime() - at;
    if (late < 0) return { up: false, endedAt: null, reason: `waiting for ${time}` };
    if (late > CLOCK_WINDOW_MS) return { up: false, endedAt: null, reason: `${time} was too long ago; next is tomorrow` };
    return { up: true, endedAt: new Date(at).toISOString(), via: 'clock', reason: `it is past ${time}`, from: [], sources: ['clock'] };
  }
}
