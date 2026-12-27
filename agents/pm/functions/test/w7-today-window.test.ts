import { describe, it, expect } from 'vitest';
import { operatorDayWindow } from '../src/calendar/holds';

const summer = new Date('2026-07-15T18:00:00.000Z');
const winter = new Date('2026-01-15T18:00:00.000Z');

type Case = { tz: string; now: Date; min: string; max: string };
const cases: Case[] = [
  { tz: 'America/New_York',    now: summer, min: '2026-07-15T04:00:00.000Z', max: '2026-07-16T03:59:59.000Z' },
  { tz: 'America/New_York',    now: winter, min: '2026-01-15T05:00:00.000Z', max: '2026-01-16T04:59:59.000Z' },
  { tz: 'America/Los_Angeles', now: summer, min: '2026-07-15T07:00:00.000Z', max: '2026-07-16T06:59:59.000Z' },
  { tz: 'Europe/London',       now: summer, min: '2026-07-14T23:00:00.000Z', max: '2026-07-15T22:59:59.000Z' },
  { tz: 'UTC',                 now: summer, min: '2026-07-15T00:00:00.000Z', max: '2026-07-15T23:59:59.000Z' },
];

describe('operatorDayWindow — civil-day bracket across tz/DST', () => {
  it.each(cases)('$tz → $min', ({ tz, now, min, max }) => {
    const { timeMin, timeMax } = operatorDayWindow(tz, now);
    expect(timeMin).toBe(min);
    expect(timeMax).toBe(max);
  });
});
