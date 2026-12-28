import { HERE, away } from '../platform/here';
import { zoneName, addDays, atClock, daysBetween, localDay, sayWhen, startOfDay as dayStart, type When } from '../platform/local-time';
import { settings } from '../profile/settings';
const TZ = HERE;

export { weekdayOf } from '../platform/local-time';
export { addDays, daysBetween };

/** The date on a local clock, as 2026-12-26. */
export const localDate = (at: When, timeZone = TZ): string => localDay(at, timeZone);
/** The local day `n` days before today. */
export const daysAgo = (n: number): string => addDays(localDate(Date.now()), -n);

/** The moment a local clock shows `time` ("07:00") on `day`, in any time zone and across a clock change. */
export const localMoment = (day: string, time: string, timeZone = TZ): number => atClock(day, time, timeZone).getTime();

/** When `day` begins. That is midnight, except where the clocks go forward at midnight and the day begins at 01:00. */
export const startOfDay = (day: string, timeZone = TZ): number => dayStart(day, timeZone).getTime();

export const fmtDate = (ts: When): string => sayWhen(ts, TZ, 'date');
export const fmtDay = (at: When): string => sayWhen(at, TZ, 'day');
export const fmtDateTime = (at: When): string => sayWhen(at, TZ, 'day-time');
export const fmtTime = (at: When): string => sayWhen(at, TZ, 'time');
export const fmtFullDate = (d: Date = new Date()): string => sayWhen(d, TZ, 'full-date');
/** What the time zone is called where the operator is, or was at that moment. */
export const zoneSaid = (at: When = new Date()): string => (away(at) ? zoneName(HERE, at) : settings.timeZoneLabel);
/** A time already in words, with its zone. On a trip sayWhen has named it. */
export const withZone = (text: string, at: When): string => (away(at) ? text : `${text} ${settings.timeZoneLabel}`);
export const fmtNowET = (d: Date = new Date()): string => `${sayWhen(d, TZ, 'full-date')} — ${sayWhen(d, TZ, 'time-zone')}`;
