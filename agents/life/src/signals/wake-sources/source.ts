import { localDate } from '../../utils/date';

/** What the Signals page holds for Wake Detection. Every source reads the ones it needs. */
export interface WakeSettings {
  wakeSource: string;
  armSleepMinutes: number;
  fireStepThreshold: number;
  sleepEndedMinutes: number;
  wakeEarliest: string;
  wakeAt: string;
}

export const WAKE_DEFAULTS: WakeSettings = {
  wakeSource: 'sleep-and-steps',
  armSleepMinutes: 120,
  fireStepThreshold: 10,
  sleepEndedMinutes: 30,
  wakeEarliest: '05:00',
  wakeAt: '07:00',
};

/** `endedAt` is when the night ended, or the moment the person was seen to be up when there is no sleep record. */
export type WakeLook =
  | { up: true; endedAt: string; reason: string; via: string; from: string[]; sources: string[]; steps?: number }
  | { up: false; endedAt: string | null; reason: string };

/**
 * One way of knowing that the person is up. It only answers the question. What follows (once a day, the wake signal,
 * the morning card) is in ../wake.ts and is the same for every source.
 *
 * To add one: extend this class and add it to ./index.ts, or call bindWakeSource from an add-on.
 */
export abstract class WakeSource {
  abstract readonly id: string;
  /** As the Signals page and the health page show it. */
  abstract readonly name: string;
  /** Which of the settings it reads. */
  abstract readonly uses: readonly (keyof WakeSettings)[];
  /** Whether it waits for a sleep record, and for the phone's steps. The health page blames nothing a source doesn't use. */
  readonly needsSleep: boolean = false;
  readonly needsPhoneSteps: boolean = false;

  /** The days that may still need a wake, for the check every 15 minutes. */
  async days(now: Date): Promise<string[]> { return [localDate(now.getTime())]; }
  abstract look(day: string, now: Date, s: WakeSettings): Promise<WakeLook>;
}

export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
