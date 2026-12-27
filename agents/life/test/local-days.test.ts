import './fixtures/profile';
import { describe, expect, it } from 'vitest';
import { localDate, startOfDay } from '../src/utils/date';
import { etDayBounds } from '../src/signals/derive/daily';
import { weekdayLabel } from '../src/miner/gather';

const DAY = 86_400_000;
const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
const at = (day: string, zone: string) => new Date(startOfDay(day, zone)).toISOString().slice(0, 16);
const hours = (day: string, zone: string) => (startOfDay(new Date(Date.parse(`${day}T12:00:00Z`) + DAY).toISOString().slice(0, 10), zone) - startOfDay(day, zone)) / 3600_000;

describe('a day begins at midnight where you live', () => {
  it.each([
    ['America/New_York', '2026-01-15T05:00', '2026-07-15T04:00'],
    ['Europe/London', '2026-01-15T00:00', '2026-07-14T23:00'],
    ['Europe/Berlin', '2026-01-14T23:00', '2026-07-14T22:00'],
    ['Asia/Kolkata', '2026-01-14T18:30', '2026-07-14T18:30'],
    ['Australia/Sydney', '2026-01-14T13:00', '2026-07-14T14:00'],
    ['Pacific/Auckland', '2026-01-14T11:00', '2026-07-14T12:00'],
  ])('%s, in January and in July', (zone, january, july) => {
    expect(at('2026-01-15', zone)).toBe(january);
    expect(at('2026-07-15', zone)).toBe(july);
  });

  it.each([
    ['America/New_York', '2026-03-08', 23], ['America/New_York', '2026-11-01', 25],
    ['Europe/London', '2026-03-29', 23], ['Europe/London', '2026-10-25', 25],
    ['Europe/Berlin', '2026-03-29', 23], ['Europe/Berlin', '2026-10-25', 25],
    ['Australia/Sydney', '2026-10-04', 23], ['Australia/Sydney', '2026-04-05', 25],
    ['Pacific/Auckland', '2026-09-27', 23], ['Pacific/Auckland', '2026-04-05', 25],
    ['Asia/Kolkata', '2026-03-29', 24], ['Australia/Lord_Howe', '2026-10-04', 23.5],
    // The clocks go forward at midnight here, so there is no 00:00 on that day.
    ['America/Santiago', '2026-09-06', 23], ['America/Havana', '2026-03-08', 23],
  ])('%s: %s has %d hours', (zone, day, n) => expect(hours(day, zone)).toBe(n));

  it('every day of a year begins at its first moment, in every zone tried', () => {
    for (const zone of ['Europe/London', 'Europe/Berlin', 'Asia/Kolkata', 'Australia/Sydney', 'Pacific/Auckland', 'Pacific/Kiritimati', 'America/Santiago', 'Atlantic/Azores']) {
      for (const day of days('2026-01-01', '2026-12-31')) {
        const start = startOfDay(day, zone);
        expect([zone, localDate(start, zone), localDate(start - 1, zone) < day]).toEqual([zone, day, true]);
      }
    }
  }, 60_000);

  it('New York days are what the list of UTC hours used to give', () => {
    const before = (day: string) => [4, 5].map(h => Date.parse(`${day}T0${h}:00:00Z`))
      .find(t => localDate(t) === day && new Date(t).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }) === '00:00');
    for (const day of days('2025-01-01', '2027-12-31')) expect(etDayBounds(day).start.getTime()).toBe(before(day));
  }, 60_000);
});

it('a date is named by its own weekday', () => {
  expect(weekdayLabel('2026-12-26')).toBe('Saturday, Dec 26');
});
