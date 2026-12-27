import { rrulestr } from 'rrule';
import type { Schedule } from './types';
import { fromFloating, toFloating } from './time';

// Guard padding (±36h) around the query window so a DST offset shift near the
// window edge can never drop an occurrence before we filter by real instants.
const PAD_MS = 36 * 60 * 60 * 1000;

/**
 * All real instants at which `schedule` fires within (after, upTo], ascending.
 *
 * tz-correct (DST-aware): the RRULE is expanded in floating wall-clock space
 * (see time.ts), each occurrence is mapped to its real instant in `schedule.tz`,
 * then filtered precisely against the real window. `after` is EXCLUSIVE and
 * `upTo` INCLUSIVE — the contract a once-a-minute evaluator needs when it tracks
 * its own last-run watermark (no double-fire, no gap).
 */
export function occurrencesBetween(schedule: Schedule, after: Date, upTo: Date): Date[] {
  const rule = rrulestr(schedule.rrule);
  const lo = toFloating(new Date(after.getTime() - PAD_MS), schedule.tz);
  const hi = toFloating(new Date(upTo.getTime() + PAD_MS), schedule.tz);
  return rule
    .between(lo, hi, true)
    .map((floating) => fromFloating(floating, schedule.tz))
    .filter((real) => real.getTime() > after.getTime() && real.getTime() <= upTo.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
}

/**
 * The most recent real instant at which `schedule` fired within (after, upTo],
 * or null if it did not fire in the window.
 */
export function firedInWindow(schedule: Schedule, after: Date, upTo: Date): Date | null {
  const hits = occurrencesBetween(schedule, after, upTo);
  return hits.length > 0 ? hits[hits.length - 1] : null;
}

/**
 * The next real instant at or after `from` that `schedule` fires, searching up
 * to `withinDays` ahead (default ~1 year). Null if none in range. Used for
 * reminder pre-arming and gate autoLock scheduling.
 */
export function nextOccurrence(schedule: Schedule, from: Date, withinDays = 366): Date | null {
  const rule = rrulestr(schedule.rrule);
  const lo = toFloating(new Date(from.getTime() - PAD_MS), schedule.tz);
  const hi = toFloating(new Date(from.getTime() + withinDays * 24 * 60 * 60 * 1000 + PAD_MS), schedule.tz);
  const hits = rule
    .between(lo, hi, true)
    .map((floating) => fromFloating(floating, schedule.tz))
    .filter((real) => real.getTime() >= from.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  return hits.length > 0 ? hits[0] : null;
}
