import { DateTime } from 'luxon';

/**
 * "Floating local" bridge for tz-correct RRULE expansion.
 *
 * The `rrule` library is NOT DST-aware: it recurs over naive wall-clock times
 * treated as UTC. We therefore carry the tz separately (Schedule.tz) and map
 * between real instants and floating wall-clock:
 *
 *   toFloating(instant, tz)   → a Date whose UTC fields equal the wall-clock
 *                               reading of `instant` in `tz`.
 *   fromFloating(floating, tz)→ the real instant whose wall-clock reading in
 *                               `tz` equals the floating Date's UTC fields.
 *
 * Used only inside schedule.ts; everywhere else times are real instants.
 */
export function toFloating(instant: Date, tz: string): Date {
  const dt = DateTime.fromJSDate(instant, { zone: tz });
  return new Date(
    Date.UTC(dt.year, dt.month - 1, dt.day, dt.hour, dt.minute, dt.second, dt.millisecond),
  );
}

export function fromFloating(floating: Date, tz: string): Date {
  const dt = DateTime.fromObject(
    {
      year: floating.getUTCFullYear(),
      month: floating.getUTCMonth() + 1,
      day: floating.getUTCDate(),
      hour: floating.getUTCHours(),
      minute: floating.getUTCMinutes(),
      second: floating.getUTCSeconds(),
      millisecond: floating.getUTCMilliseconds(),
    },
    { zone: tz },
  );
  return dt.toJSDate();
}

/** Local calendar date ("YYYY-MM-DD") of an instant in a tz. */
export function localDateString(instant: Date, tz: string): string {
  return DateTime.fromJSDate(instant, { zone: tz }).toFormat('yyyy-MM-dd');
}

/** Local wall-clock hour [0-23] of an instant in a tz (quiet-hours / assertions). */
export function localHour(instant: Date, tz: string): number {
  return DateTime.fromJSDate(instant, { zone: tz }).hour;
}
