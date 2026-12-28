import { addDays, instantOf, localDay, localIso, weekdayOf } from './local-time.js';

/** The one time zone PM works in, from his profile. It is written in when the pages are built. */
export const ZONE       = '{{dashboard.timezone}}';
export const ZONE_LABEL = '{{dashboard.zoneLabel}}';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_LABELS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const BY_NUMBER = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** What a clock in PM's zone shows, "2026-12-26T09:30". */
export const wallClock = (date = new Date()) => localIso(date, ZONE).slice(0, 16);

/** The moment a clock in PM's zone shows this. */
export const fromWallClock = (text) => instantOf(text, ZONE);

export const today = () => localDay(new Date(), ZONE);

export { addDays };

/** The first and last day of the work week `date` falls in. A week starts after its longest break. */
export function workWeekOf(date, workingDays) {
  let start = 1, longest = -1;
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    if (!workingDays.includes(BY_NUMBER[day])) continue;
    let gap = 0;
    while (gap < 6 && !workingDays.includes(BY_NUMBER[(day + 6 - gap) % 7])) gap++;
    if (gap > longest) { start = day; longest = gap; }
  }
  const first = addDays(date, -((weekdayOf(date) - start + 7) % 7));
  return { first, last: addDays(first, 6 - Math.max(0, longest)) };
}
