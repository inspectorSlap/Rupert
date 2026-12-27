import type { AlarmView } from '../store/alarm';
import { installation } from '../installation';
import { DEFAULT_TRACK } from './alarmAudio';

/**
 * The wake-up alarm's phase on the kiosk — a pure mirror of the server's phaseAt
 * (functions/src/lib/alarm.ts) over the server's instants plus any taps made here. Keep the two in
 * step; test/wakePhase.test.ts pins this side.
 */

export const RING_MINUTES = 15;
export const SNOOZE_MINUTES = 9;
const MIN = 60_000;

export type WakePhase = 'idle' | 'sunrise' | 'ringing' | 'snoozed' | 'done';

/** Taps made on this kiosk bound to one server-issued occurrence. */
export interface LocalTaps {
  occurrenceId: string;
  up?: boolean;
  snoozeUntil?: number;
}

export interface WakeState {
  phase: WakePhase;
  snoozeUntil: number | null;
  /** 0..1 through the sunrise (for the music's rise) */
  progress: number;
}

/**
 * The occurrence a tap belongs to: the server's ID, or (for an older cached plan without one) a
 * kiosk-only key from the plan's own date and ring time. A kiosk-only tap applies locally and is
 * never sent, since the server could not match it.
 */
export function tapOccurrence(plan: { occurrenceId?: string; date: string; ringAt: number } | null | undefined): string | undefined {
  if (!plan) return undefined;
  return plan.occurrenceId ?? `local:${plan.date}:${plan.ringAt}`;
}

/** Same rules as the server's phaseAt, over the server's instants + any local taps. */
export function wakePhase(view: AlarmView | null, local: LocalTaps | null, now: number): WakeState {
  const plan = view?.plan;
  if (!plan || now < plan.sunriseAt) return { phase: 'idle', snoozeUntil: null, progress: 0 };
  const mine = local && local.occurrenceId === tapOccurrence(plan) ? local : null;
  const up = view.up || mine?.up === true;
  const snoozeUntil = Math.max(view.snoozeUntil ?? 0, mine?.snoozeUntil ?? 0) || null;
  const stopAt = Math.max(plan.ringAt, snoozeUntil ?? 0) + RING_MINUTES * MIN;
  const progress = Math.min(1, Math.max(0, (now - plan.sunriseAt) / (plan.ringAt - plan.sunriseAt)));
  if (up || now >= stopAt) return { phase: 'done', snoozeUntil, progress: 1 };
  if (now < plan.ringAt) return { phase: 'sunrise', snoozeUntil, progress };
  if (snoozeUntil && now < snoozeUntil) return { phase: 'snoozed', snoozeUntil, progress: 1 };
  return { phase: 'ringing', snoozeUntil, progress: 1 };
}

/** The sunrise bed's level: a whisper at first, rising with the light to ~45% of the wake level. */
export const sunriseLevel = (progress: number, volume: number) => (volume / 100) * (0.08 + 0.37 * progress ** 1.5);


export const TEST_SUNRISE_MS = 30_000;
export const TEST_RING_MS = 2 * 60_000;

/** A test run's view: the same alarm, on a 30-second sunrise starting at `startedAt`. */
export function testView(view: AlarmView | null, startedAt: number): AlarmView {
  const ringAt = startedAt + TEST_SUNRISE_MS;
  const base: AlarmView = view ?? {
    config: { schoolTime: installation.alarm.schoolTime, oneOffs: {}, wakeTrack: DEFAULT_TRACK, volume: 70 },
    cap: installation.alarm.latestSchoolTime,
    plan: null,
    snoozeUntil: null,
    up: false,
    tomorrow: { date: '', school: 'no-school' },
  };
  return {
    ...base,
    plan: { date: `test-${startedAt}`, reason: 'one-off', time: '', sunriseAt: startedAt, ringAt, stopAt: ringAt + TEST_RING_MS },
    snoozeUntil: null,
    up: false,
  };
}
