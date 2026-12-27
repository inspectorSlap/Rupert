/** Monday first, the order the dashboard shows them in. */
export const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type DayKey = typeof DAY_KEYS[number];
export const MONDAY_TO_FRIDAY: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri'];

const BY_NUMBER: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** The day of the week of a calendar date, "2026-12-26". */
export const dayKeyOf = (date: string): DayKey => BY_NUMBER[new Date(`${date}T12:00:00Z`).getUTCDay()];

export const isWorkingDate = (date: string, workingDays: readonly DayKey[]): boolean => workingDays.includes(dayKeyOf(date));

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The day a work week starts on (0 is Sunday) and how many days it runs to its last working day. It starts after the longest break. */
export function workWeek(workingDays: readonly DayKey[]): { start: number; span: number } {
  let start = 1, longest = -1;
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    if (!workingDays.includes(BY_NUMBER[day])) continue;
    let gap = 0;
    while (gap < 6 && !workingDays.includes(BY_NUMBER[(day + 6 - gap) % 7])) gap++;
    if (gap > longest) { start = day; longest = gap; }
  }
  return { start, span: 7 - Math.max(0, longest) };
}

/** The first day of the work week `date` falls in. */
export function workWeekStart(date: string, workingDays: readonly DayKey[]): string {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addDays(date, -((day - workWeek(workingDays).start + 7) % 7));
}
