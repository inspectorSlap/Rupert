/** The one time zone PM works in, from his profile. It is written in when the pages are built. */
export const ZONE       = '{{dashboard.timezone}}';
export const ZONE_LABEL = '{{dashboard.zoneLabel}}';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_LABELS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const BY_NUMBER = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** What a clock in PM's zone shows, "2026-12-26T09:30". */
export function wallClock(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date).replace(' ', 'T');
}

/** The moment a clock in PM's zone shows this. */
export function fromWallClock(text) {
  const naive  = Date.parse(`${text}:00Z`);
  const offset = at => Date.parse(`${wallClock(new Date(at))}:00Z`) - at;
  const before = offset(naive - 86400000), after = offset(naive + 86400000);
  return new Date(naive - ([before, after].find(o => offset(naive - o) === o) ?? before));
}

export const today = () => wallClock().slice(0, 10);

export function addDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The first and last day of the work week `date` falls in. A week starts after its longest break. */
export function workWeekOf(date, workingDays) {
  let start = 1, longest = -1;
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    if (!workingDays.includes(BY_NUMBER[day])) continue;
    let gap = 0;
    while (gap < 6 && !workingDays.includes(BY_NUMBER[(day + 6 - gap) % 7])) gap++;
    if (gap > longest) { start = day; longest = gap; }
  }
  const first = addDays(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() - start + 7) % 7));
  return { first, last: addDays(first, 6 - Math.max(0, longest)) };
}
