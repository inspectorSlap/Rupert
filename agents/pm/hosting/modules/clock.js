import { addDays, follow, HERE, instantOf, localDay, localIso, weekdayOf, zoneName } from './local-time.js';

// Home's time zone, from PM's profile. It is written in when the pages are built.
const HOME = '{{dashboard.timezone}}';
follow(HOME);
/** The one time zone PM works in: wherever the operator is, as he heard it from Life. Until that arrives it is home's. */
export const ZONE = HERE;
export const zoneLabel = () => zoneName(ZONE);

/** Hears where the operator is, and keeps hearing. A slow answer doesn't hold the page up. */
export const findOperator = (db) => Promise.race([
  new Promise((done) => db.collection('settings').doc('clock').onSnapshot((s) => { follow(HOME, s.data()?.stays ?? []); done(); }, done)),
  new Promise((done) => setTimeout(done, 2000)),
]);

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
