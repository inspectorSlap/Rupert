import { db } from '../../firestore/admin';
import { RAW } from '../raw-collections';
import { WakeSource, type WakeLook, type WakeSettings } from './source';
import { PHONE_STEP_ORIGINS, phoneStepsSince, wakeFires, type StepRecord } from './steps';

/** A night long enough to count, whichever device recorded it. */
abstract class SleepBased extends WakeSource {
  override readonly needsSleep = true;

  override async days(): Promise<string[]> {
    const snap = await db.collection(RAW.sleepSessions).orderBy('sessionDate', 'desc').limit(2).get();
    return snap.docs.map(d => String((d.data() as any)?.sessionDate ?? d.id));
  }

  async look(day: string, now: Date, s: WakeSettings): Promise<WakeLook> {
    const snap = await db.collection(RAW.sleepSessions).doc(day).get();
    if (!snap.exists) return { up: false, endedAt: null, reason: 'no sleep record for this date' };
    const data = snap.data() as any;
    const endedAt = data?.endTime ? String(data.endTime) : null;
    const minutes = typeof data?.totalDurationMinutes === 'number' ? data.totalDurationMinutes : null;
    if (minutes == null || minutes < s.armSleepMinutes) {
      return { up: false, endedAt, reason: `sleep ${minutes ?? 'null'}min < arm floor ${s.armSleepMinutes}min — not a real sleep yet` };
    }
    if (!endedAt) return { up: false, endedAt: null, reason: 'armed (>= sleep floor) but no endTime on the record yet' };
    return this.after({ day, now, s, endedAt, minutes, startedAt: data?.startTime ? String(data.startTime) : null, source: String(data?.source ?? 'ultrahuman') });
  }

  protected abstract after(night: { day: string; now: Date; s: WakeSettings; endedAt: string; minutes: number; startedAt: string | null; source: string }): Promise<WakeLook>;
}

/** The count starts at zero once the person has slept long enough, and the phone's own steps from then on say they are up. */
export class SleepAndSteps extends SleepBased {
  readonly id = 'sleep-and-steps';
  readonly name = 'Sleep, then steps on the phone';
  readonly uses = ['armSleepMinutes', 'fireStepThreshold'] as const;
  override readonly needsPhoneSteps = true;

  protected async after({ day, s, endedAt, minutes, startedAt, source }: Parameters<SleepBased['after']>[0]): Promise<WakeLook> {
    const sleepStartMs = startedAt ? new Date(startedAt).getTime() : NaN;
    if (!Number.isFinite(sleepStartMs)) return { up: false, endedAt, reason: 'armed but no sleep startTime — cannot place the reset' };
    const resetAtMs = sleepStartMs + s.armSleepMinutes * 60_000;
    const recDoc = (await db.collection(RAW.phoneStepRecords).doc(day).get()).data() as any;
    const records: StepRecord[] = Array.isArray(recDoc?.records) ? recDoc.records : [];
    const steps = phoneStepsSince(records, PHONE_STEP_ORIGINS, resetAtMs);
    if (!wakeFires({ phoneStepsSinceReset: steps, floor: s.fireStepThreshold })) {
      return { up: false, endedAt, reason: `armed (${minutes}min); phone steps since reset ${new Date(resetAtMs).toISOString()} = ${steps} < ${s.fireStepThreshold}` };
    }
    return { up: true, endedAt, steps, via: 'phone-ambulation', reason: `${steps} phone steps since the reset after a ${minutes}min sleep`,
      from: [`${RAW.sleepSessions}/${day}`, `${RAW.phoneStepRecords}/${day}`], sources: [source, 'android_bridge'] };
  }
}

/** For someone whose phone stays put: the sleep record has ended, and hasn't grown for a while. */
export class SleepEnds extends SleepBased {
  readonly id = 'sleep-ends';
  readonly name = 'When a sleep has ended';
  readonly uses = ['armSleepMinutes', 'sleepEndedMinutes'] as const;

  protected async after({ day, now, s, endedAt, minutes, source }: Parameters<SleepBased['after']>[0]): Promise<WakeLook> {
    const since = Math.floor((now.getTime() - Date.parse(endedAt)) / 60_000);
    if (!(since >= s.sleepEndedMinutes)) return { up: false, endedAt, reason: `a ${minutes}min sleep ended ${since}min ago; waiting for ${s.sleepEndedMinutes}min` };
    return { up: true, endedAt, via: 'sleep-ended', reason: `a ${minutes}min sleep ended ${since}min ago`, from: [`${RAW.sleepSessions}/${day}`], sources: [source] };
  }
}
