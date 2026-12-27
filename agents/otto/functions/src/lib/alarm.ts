import { DateTime } from 'luxon';
import { z } from 'zod';
import { settings } from '../profile/settings';
import type { Baseline, Effect, OneOff } from './scheduleV2/types';

/**
 * The child's wake-up alarm — the pure rules (no I/O, injected clock).
 *
 * WHEN it rings is a server decision: `nextPlan` turns the config + the v2 schedule into concrete
 * instants, and the kiosk only honors those instants (it caches them so the music still plays if
 * Wi-Fi drops). WHAT the lights do each minute is `alarmStep` — the scheduled tick sends it.
 *
 *   - A SCHOOL day rings at `schoolTime`. "Is there school?" is the schedule's own
 *     answer: the day's frame has a school block. A holiday (setFrame → open) or a DELAYED OPENING
 *     (adjustSchool moving the start later) means no school alarm. Summer: revisit.
 *   - Any date can carry a ONE-OFF ring time (a weekend alarm). It runs once.
 *   - `alarm.on: false` in the settings switches all of it off: no ring, no sunrise.
 *   - The child may never push a school-day ring past SCHOOL_CAP; earlier is always fine.
 */

export const SCHOOL_CAP = settings.alarm.latestSchoolTime;
export const DEFAULT_SCHOOL_TIME = settings.alarm.schoolTime;
/** No alarm before this — a guard against a mis-tap setting 12:05am, not a parenting rule. */
export const EARLIEST = '05:00';
export const SUNRISE_MINUTES = 10;
export const SNOOZE_MINUTES = 9;
/** Music stops on its own this long after the (last) ring; the lights stay on. */
export const RING_MINUTES = 15;
/** How far ahead a one-off may be set. */
export const ONE_OFF_DAYS = 14;

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const Hhmm = z.string().regex(HHMM_RE);
export const DateKey = z.string().regex(DATE_RE);
/** A track id from the kiosk's catalog (the kiosk resolves it; unknown ids fall back to the default). */
export const TrackId = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const AlarmConfigSchema = z.object({
  schoolTime: Hhmm,
  oneOffs: z.record(DateKey, Hhmm),
  wakeTrack: TrackId,
  /** 10-100: the wake track's level; the sunrise bed rises toward a fraction of it. */
  volume: z.number().int().min(10).max(100),
});
export type AlarmConfig = z.infer<typeof AlarmConfigSchema>;

export const DEFAULT_CONFIG: AlarmConfig = {
  schoolTime: DEFAULT_SCHOOL_TIME,
  oneOffs: {},
  wakeTrack: 'mouse-business',
  volume: 70,
};

/** What the kiosk may change. `.strict()`: nothing else rides along. */
export const SetAlarmInputSchema = z
  .object({
    schoolTime: Hhmm.optional(),
    /** time null clears that date's one-off. */
    oneOff: z.object({ date: DateKey, time: Hhmm.nullable() }).strict().optional(),
    wakeTrack: TrackId.optional(),
    volume: z.number().int().min(10).max(100).optional(),
  })
  .strict();
export type SetAlarmInput = z.infer<typeof SetAlarmInputSchema>;

export type SchoolStatus = 'school' | 'no-school' | 'delayed';

/** The slice of scheduleV2/current the alarm reads. */
export interface ScheduleSlice {
  tz: string;
  baseline: Pick<Baseline, 'frames' | 'dayFrame'> | null;
  oneoffs: OneOff[];
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Is there school on `date` (YYYY-MM-DD, local)? Uses the same frame + one-off rules as the compiler. */
export function schoolStatus(sched: ScheduleSlice, date: string): SchoolStatus {
  if (!sched.baseline) return 'no-school';
  const weekday = DateTime.fromISO(date, { zone: sched.tz }).weekday % 7; // luxon: Mon=1..Sun=7 → Sun=0
  const ops: Effect[] = sched.oneoffs.filter((o) => o.date === date).flatMap((o) => o.ops ?? []);
  const setFrame = ops.find((o) => o.op === 'setFrame') as Extract<Effect, { op: 'setFrame' }> | undefined;
  const frameId = setFrame?.frame ?? sched.baseline.dayFrame[String(weekday)] ?? 'open';
  const school = sched.baseline.frames[frameId]?.anchors.find((a) => a.role === 'block' && a.tag === 'school');
  if (!school) return 'no-school';
  const adj = ops.find((o) => o.op === 'adjustSchool') as Extract<Effect, { op: 'adjustSchool' }> | undefined;
  if (adj?.start && toMin(adj.start) > toMin(school.at)) return 'delayed';
  return 'school';
}

export interface RingPlan {
  occurrenceId: string;
  date: string;
  reason: 'school' | 'one-off';
  time: string;
  sunriseAt: number;
  ringAt: number;
}

/** The ring for one local date, or null when that date doesn't ring. */
export function planFor(config: AlarmConfig, sched: ScheduleSlice, date: string, on = settings.alarm.on): RingPlan | null {
  if (!on) return null;
  const oneOff = config.oneOffs[date];
  const status = schoolStatus(sched, date);
  const time = oneOff ?? (status === 'school' ? config.schoolTime : null);
  if (!time) return null;
  const ringAt = DateTime.fromISO(`${date}T${time}`, { zone: sched.tz }).toMillis();
  const sunriseAt = ringAt - SUNRISE_MINUTES * 60_000;
  if (!Number.isFinite(ringAt)) return null;
  return {
    occurrenceId: `${date}:${ringAt}:${sunriseAt}`,
    date,
    reason: oneOff ? 'one-off' : 'school',
    time,
    sunriseAt,
    ringAt,
  };
}

/** The current-or-next ring: the first plan (today onward) whose ring window hasn't closed. */
export function nextPlan(config: AlarmConfig, sched: ScheduleSlice, now: number, state?: AlarmState | null): RingPlan | null {
  const today = DateTime.fromMillis(now, { zone: sched.tz }).startOf('day');
  for (let i = 0; i < 8; i++) {
    const date = today.plus({ days: i }).toFormat('yyyy-MM-dd');
    const plan = planFor(config, sched, date);
    if (plan && now < stopAt(plan, state)) return plan;
  }
  return null;
}

/** Per-occurrence runtime state (alarm/state). */
export interface AlarmState {
  date: string;
  occurrenceId: string;
  revision?: number;
  lightOwner?: string;
  lastActionAt?: number;
  /** The child tapped I'M UP — the ring is over. */
  up?: boolean;
  snoozeUntil?: number;
  snoozes?: number;
  /** Started by an explicit setAlarm: this occurrence rings even if the morning's earlier one was dismissed. */
  explicit?: boolean;
  /** The last light step claimed for at-most-once execution. */
  lastStep?: string;
  lastStepAt?: number;
}

/**
 * The state for this occurrence. When the day's ring time moves without anyone setting the alarm (a
 * new occurrence on the same date with no state of its own), I'M UP carries over, and so does a ring
 * that already finished: the child is not woken a second time that morning. An alarm set on purpose
 * through setAlarm writes its own fresh, `explicit` state first, so it rings. Only `up` carries;
 * snoozes and light steps belong to the old occurrence.
 */
export function stateFor(plan: RingPlan, state?: AlarmState | null, now?: number): AlarmState {
  if (state?.occurrenceId === plan.occurrenceId) return state;
  const fresh: AlarmState = { date: plan.date, occurrenceId: plan.occurrenceId, revision: state?.revision ?? 0 };
  if (state && state.date === plan.date && (state.up || ringFinished(state, now))) fresh.up = true;
  return fresh;
}

/** Had this state's own occurrence finished ringing by `now`? (Its ring time is in its occurrence ID.) */
function ringFinished(state: AlarmState, now: number | undefined): boolean {
  if (now === undefined) return false;
  const ringAt = Number(state.occurrenceId?.split(':')[1]);
  if (!Number.isFinite(ringAt)) return false;
  return now >= Math.max(ringAt, state.snoozeUntil ?? 0) + RING_MINUTES * 60_000;
}

/** When the music stops on its own: RING_MINUTES after the ring, or after the last snooze ends. */
export function stopAt(plan: RingPlan, state?: AlarmState | null): number {
  const s = stateFor(plan, state);
  return Math.max(plan.ringAt, s.snoozeUntil ?? 0) + RING_MINUTES * 60_000;
}

export type Phase = 'idle' | 'sunrise' | 'ringing' | 'snoozed' | 'done';

export function phaseAt(plan: RingPlan | null, state: AlarmState | null | undefined, now: number): Phase {
  if (!plan || now < plan.sunriseAt) return 'idle';
  const s = stateFor(plan, state, now);
  if (s.up || now >= stopAt(plan, s)) return 'done';
  if (now < plan.ringAt) return 'sunrise';
  if (s.snoozeUntil && now < s.snoozeUntil) return 'snoozed';
  return 'ringing';
}

/** A light setting in setRoomLights' own input shape (always the whole room, never a side). */
export type LightTarget =
  | { kind: 'color'; rgb: [number, number, number]; brightness: number }
  | { kind: 'white'; temp: number; brightness: number };

/** Full daylight at the ring. */
export const RING_LIGHT: LightTarget = { kind: 'white', temp: 70, brightness: 100 };
/** A soft warm glow while snoozing. */
export const SNOOZE_LIGHT: LightTarget = { kind: 'white', temp: 0, brightness: 15 };

/**
 * The sunrise, one step a minute (k = 0 … SUNRISE_MINUTES-1): a deep-orange ember that warms to
 * amber, then warm white climbing toward daylight. Brightness eases in (quadratic) so the first
 * minutes are barely there — the way a real sunrise feels.
 */
export function sunriseLight(k: number): LightTarget {
  const t = Math.min(Math.max(k, 0), SUNRISE_MINUTES - 1) / SUNRISE_MINUTES;
  const brightness = Math.max(1, Math.round(1 + 99 * t * t));
  if (k < 3) return { kind: 'color', rgb: [255, 60 + 35 * k, 0], brightness };
  const temp = Math.round(((k - 3) / (SUNRISE_MINUTES - 4)) * 60);
  return { kind: 'white', temp, brightness };
}

/** What the tick should do to the lights right now, or null. `step` is the idempotency key. */
export function alarmStep(
  plan: RingPlan | null,
  state: AlarmState | null | undefined,
  now: number,
): { step: string; light: LightTarget } | null {
  if (!plan) return null;
  const s = stateFor(plan, state, now);
  const phase = phaseAt(plan, s, now);
  let want: { step: string; light: LightTarget } | null = null;
  if (phase === 'sunrise') {
    const k = Math.floor((now - plan.sunriseAt) / 60_000);
    want = { step: `sunrise-${k}`, light: sunriseLight(k) };
  } else if (phase === 'ringing') {
    want = { step: `ring-${s.snoozes ?? 0}`, light: RING_LIGHT };
  } else if (phase === 'snoozed') {
    want = { step: `snooze-${s.snoozes ?? 0}`, light: SNOOZE_LIGHT };
  }
  if (!want || s.lastStep === want.step) return null;
  return want;
}

/**
 * Apply a kiosk change under the family's rules. A school-day time (and a one-off on a school day)
 * may not be later than SCHOOL_CAP; earlier is always fine; nothing before EARLIEST. One-offs:
 * today … +ONE_OFF_DAYS. Past one-offs are pruned on every write.
 */
export function applySetAlarm(
  config: AlarmConfig,
  input: SetAlarmInput,
  sched: ScheduleSlice,
  now: number,
): { ok: true; config: AlarmConfig } | { ok: false; error: string } {
  const next: AlarmConfig = { ...config, oneOffs: { ...config.oneOffs } };
  const tooEarly = (t: string) => toMin(t) < toMin(EARLIEST);
  const pastCap = (t: string) => toMin(t) > toMin(SCHOOL_CAP);
  const today = DateTime.fromMillis(now, { zone: sched.tz }).toFormat('yyyy-MM-dd');

  if (input.schoolTime !== undefined) {
    if (pastCap(input.schoolTime)) return { ok: false, error: `School days ring by ${SCHOOL_CAP} at the latest.` };
    if (tooEarly(input.schoolTime)) return { ok: false, error: `The alarm can't be earlier than ${EARLIEST}.` };
    next.schoolTime = input.schoolTime;
  }
  if (input.oneOff) {
    const { date, time } = input.oneOff;
    const last = DateTime.fromISO(today, { zone: sched.tz }).plus({ days: ONE_OFF_DAYS }).toFormat('yyyy-MM-dd');
    if (date < today || date > last) return { ok: false, error: 'Pick a day in the next two weeks.' };
    if (time === null) delete next.oneOffs[date];
    else {
      if (tooEarly(time)) return { ok: false, error: `The alarm can't be earlier than ${EARLIEST}.` };
      if (schoolStatus(sched, date) === 'school' && pastCap(time)) {
        return { ok: false, error: `School days ring by ${SCHOOL_CAP} at the latest.` };
      }
      next.oneOffs[date] = time;
    }
  }
  if (input.wakeTrack !== undefined) next.wakeTrack = input.wakeTrack;
  if (input.volume !== undefined) next.volume = input.volume;
  for (const d of Object.keys(next.oneOffs)) if (d < today) delete next.oneOffs[d];
  return { ok: true, config: next };
}
