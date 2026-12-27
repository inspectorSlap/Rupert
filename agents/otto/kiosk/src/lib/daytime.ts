import { nowMinutes, toMinutes } from './phases';

export type DayState = 'day' | 'night' | 'asleep';

export interface DayWindows {
  wake: string; // "HH:mm" — day begins / screensaver ends
  dusk: string; // "HH:mm" — night mode begins (≈ sunset)
  bedtime: string; // "HH:mm" — screensaver begins
}

export const DEFAULT_WINDOWS: DayWindows = { wake: '07:00', dusk: '19:00', bedtime: '21:00' };

/**
 * Which part of the day it is, from the wall clock and the household's
 * wake / dusk / bedtime times:
 *   day    → wake .. dusk     (bright, light theme)
 *   night  → dusk .. bedtime  (calm, dark theme, UI still live)
 *   asleep → bedtime .. wake  (black screensaver; wraps past midnight)
 *
 * Assumes wake < dusk < bedtime within the same evening (the normal case);
 * degrades sensibly otherwise.
 */
export function dayState(now: Date, w: DayWindows = DEFAULT_WINDOWS): DayState {
  const t = nowMinutes(now);
  const wake = toMinutes(w.wake);
  const dusk = toMinutes(w.dusk);
  const bed = toMinutes(w.bedtime);
  if (t >= bed || t < wake) return 'asleep';
  if (t >= dusk) return 'night';
  return 'day';
}

export type SaverMode = 'sleep' | 'away' | null;

/** The screensaver hides the page until a touch wakes it. Awake, everything on the page works, whatever the hour. */
export const screenCovered = (saver: SaverMode, woken: boolean): boolean => saver !== null && !woken;

export interface SaverConfig extends DayWindows {
  schoolStart: string; // "away" screensaver begins on a school day
  schoolEnd: string; // "away" screensaver ends, or earlier, when school does
  schoolOut: string | null; // when school ends today; null on a day without school
}

/**
 * When the screensaver should be up, and which kind:
 *   sleep → the bedtime..wake window (black night-light)
 *   away  → school hours on a school day (lighter, animated — nobody home)
 *   null  → Otto is active
 */
export function screensaverMode(now: Date, cfg: SaverConfig): SaverMode {
  if (dayState(now, cfg) === 'asleep') return 'sleep';
  if (!cfg.schoolOut) return null;
  const t = nowMinutes(now);
  if (t >= toMinutes(cfg.schoolStart) && t < Math.min(toMinutes(cfg.schoolEnd), toMinutes(cfg.schoolOut))) return 'away';
  return null;
}
