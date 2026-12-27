import { describe, it, expect } from 'vitest';
import { parseDateConstraintRegex } from '../src/calendar/date-parser';

const civil = (d: Date, tz: string) => d.toLocaleDateString('en-CA', { timeZone: tz });

type Case = { now: string; tz: string; c: string; want: string };
const cases: Case[] = [
  { now: '2026-09-14T00:24:00Z', tz: 'America/New_York',    c: 'tomorrow morning (Monday, September 14)', want: '2026-09-14' },
  { now: '2026-09-14T00:24:00Z', tz: 'America/Los_Angeles', c: 'tomorrow morning',                        want: '2026-09-14' },
  { now: '2026-09-14T00:24:00Z', tz: 'Europe/London',       c: 'tomorrow',                                want: '2026-09-15' },
  { now: '2026-09-14T00:24:00Z', tz: 'America/New_York',    c: 'monday',                                   want: '2026-09-14' },
  { now: '2026-09-14T00:24:00Z', tz: 'America/New_York',    c: 'today',                                    want: '2026-09-13' },
  { now: '2026-09-13T18:00:00Z', tz: 'America/New_York',    c: 'tomorrow',                                 want: '2026-09-14' },
];

describe('parseDateConstraintRegex — tz-aware relative dates', () => {
  it.each(cases)('$tz "$c" → $want', ({ now, tz, c, want }) => {
    const w = parseDateConstraintRegex(c, new Date(now), tz);
    const got = w ? civil(w.searchFrom, tz) : '(null)';
    expect(got).toBe(want);
  });
});
