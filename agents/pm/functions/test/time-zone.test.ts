import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHosting } from '../../scripts/render-installation.cjs';
import type { DayKey } from '../src/profile/working-days';

const store = await vi.hoisted(async () => (await import('./helpers/booking-transaction-fixture')).bookingTransactionFixture());
const days = vi.hoisted(() => ({ working: ['mon', 'tue', 'wed', 'thu', 'fri'] }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ db: store.db, admin: { firestore: { Timestamp: { fromDate: (date: Date) => date } } } }));
vi.mock('../src/preferences/store', () => ({
  getSchedulePreferences: async () => ({ workingDays: days.working, dayWeights: {}, preferredWindow: { startHour: 9, endHour: 17 }, absoluteCutoff: 17, hardBlocks: [], softBlocks: [] }),
}));
// An empty calendar that keeps what is booked on it. The code that searches and books is the real one.
const booked = vi.hoisted(() => new Map<string, any>());
vi.mock('../src/firestore/db', async original => ({ ...await original<object>(), getIgnoredCalendars: async () => [] }));
vi.mock('../src/gmail/auth', () => ({
  getCalendarApi: () => ({
    calendarList: { list: async () => ({ data: { items: [{ id: 'primary', summary: 'Work', primary: true, selected: true, accessRole: 'owner' }] } }) },
    events: {
      list: async () => ({ data: { items: [] } }),
      insert: async ({ requestBody }: any) => { booked.set(requestBody.id, requestBody); return { data: requestBody }; },
      get: async ({ eventId }: any) => {
        if (!booked.has(eventId)) throw { response: { status: 404 } };
        return { data: booked.get(eventId) };
      },
    },
  }),
}));

const directory = mkdtempSync(join(tmpdir(), 'pm-zone-'));
const example = () => JSON.parse(readFileSync(join(__dirname, '..', 'pm-profile.example.json'), 'utf8'));
function use(schedule: Record<string, unknown>): any {
  const profile = example();
  delete profile.schedule.timezone;
  delete profile.schedule.workingDays;
  Object.assign(profile.schedule, schedule);
  const file = join(directory, 'profile.json');
  writeFileSync(file, JSON.stringify(profile));
  vi.stubEnv('RUPERT_PM_PROFILE', file);
  vi.resetModules();
  return profile;
}
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); days.working = ['mon', 'tue', 'wed', 'thu', 'fri']; booked.clear(); store.reset(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** A place, and the Friday before each of its clock changes. Kolkata has none. */
const PLACES: [zone: string, friday: string[]][] = [
  ['America/New_York', ['2026-10-30', '2027-03-12']],
  ['Europe/Berlin', ['2026-10-23', '2027-03-26']],
  ['Australia/Sydney', ['2026-10-02', '2027-04-02']],
  ['Asia/Kolkata', ['2026-10-30']],
  ['Asia/Kathmandu', ['2026-10-30']],
];
const CASES = PLACES.flatMap(([zone, fridays]) => fridays.map(friday => ({ zone, friday })));

describe('the setting', () => {
  it('is New York and Monday to Friday when a profile has neither', async () => {
    use({});
    const settings = await import('../src/profile/settings');
    const { zoneAt } = await import('../src/platform/local-time');
    expect([settings.homeZone, settings.startingWorkingDays]).toEqual(['America/New_York', ['mon', 'tue', 'wed', 'thu', 'fri']]);
    expect(zoneAt(new Date(), settings.zone)).toBe('America/New_York');
  });

  it.each(['Mars/Olympus', 'Berlin', '', '+02:00', 5, null])('stops at start, and when the pages are built, on %j', async timezone => {
    const profile = use({ timezone });
    await expect(import('../src/profile/settings')).rejects.toThrow(/schedule\.timezone/);
    expect(() => renderHosting('index.html', profile)).toThrow(/schedule\.timezone/);
  });

  it.each([[[]], [['mon', 'funday']], ['mon']])('stops at start on working days %j', async workingDays => {
    use({ workingDays });
    await expect(import('../src/profile/settings')).rejects.toThrow(/schedule\.workingDays/);
  });

  it('reaches every scheduled job, the reports and the dashboard', async () => {
    const profile = use({ timezone: 'Asia/Kolkata' });
    const source = readFileSync(join(__dirname, '..', 'src', 'index.ts'), 'utf8');
    expect(source.match(/timeZone: +homeZone\b/g)).toHaveLength(source.match(/timeZone:/g)!.length);
    expect(renderHosting('modules/clock.js', profile)).toContain(`HOME = 'Asia/Kolkata'`);
    at('2026-10-29T20:00:00Z');
    const { fmtNow, fmtDateTime } = await import('../src/utils/date');
    expect(fmtNow()).toBe('Friday, October 30, 2026 — 1:30 AM GMT+5:30');
    expect(fmtDateTime('2026-10-30T04:00:00Z')).toBe('Fri, Oct 30, 9:30 AM');
  });
});

it('no other New York is left in the code or the pages', () => {
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
  const found = execFileSync('grep', ['-rlE', 'New_York|Eastern|-0[45]:00', join(__dirname, '..', 'src'), join(__dirname, '..', '..', 'hosting')], { encoding: 'utf8' });
  expect(found.trim().split('\n').map(file => file.split('/').at(-1))).toEqual(['settings.ts']);
});

describe.each(CASES)('$zone around $friday', ({ zone, friday }) => {
  it('each day starts at midnight, and the day before ends there', async () => {
    use({ timezone: zone });
    const { startOfDay, localWallOf } = await import('../src/calendar/wall-time');
    const { operatorDayWindow } = await import('../src/calendar/holds');
    const { dayWindow } = await import('../src/meetings/runs');
    const { addDays } = await import('../src/profile/working-days');
    for (let i = 0; i < 5; i++) {
      const date = addDays(friday, i), next = startOfDay(addDays(date, 1), zone);
      expect(localWallOf(startOfDay(date, zone), zone)).toBe(`${date}T00:00:00`);
      expect(dayWindow(date, zone)).toEqual({ sinceIso: startOfDay(date, zone).toISOString(), untilIso: next.toISOString() });
      const today = operatorDayWindow(zone, new Date(next.getTime() - 60_000));
      expect([today.timeMin, Date.parse(today.timeMax)]).toEqual([startOfDay(date, zone).toISOString(), next.getTime() - 1000]);
    }
  });

  it('offers half hours inside the local working day, on both sides of the change, and never at the weekend', async () => {
    use({ timezone: zone });
    const { startOfDay, localWallOf } = await import('../src/calendar/wall-time');
    const { findOpenSlots } = await import('../src/calendar/open-slots');
    vi.setSystemTime(startOfDay(friday, zone));
    const slots = await findOpenSlots({ durationMinutes: 30, days: 5, maxSlots: 40, maxSlotsPerDay: 99 }, 250);
    const clocks = slots.map(slot => localWallOf(new Date(slot.start), zone));
    expect(clocks[0]).toBe(`${friday}T09:00:00`);
    expect(new Set(clocks.map(clock => new Date(`${clock.slice(0, 10)}T12:00Z`).getUTCDay()))).toEqual(new Set([5, 1, 2]));
    expect(clocks.every(clock => clock.slice(11) >= '09:00:00' && clock.slice(11) <= '17:30:00' && ['00', '30'].includes(clock.slice(14, 16)))).toBe(true);
    expect(clocks.filter(clock => clock.endsWith('09:00:00'))).toHaveLength(3);
  });

  it('books an offered time at the instant it was shown', async () => {
    use({ timezone: zone });
    const { startOfDay } = await import('../src/calendar/wall-time');
    const { findOpenSlots } = await import('../src/calendar/open-slots');
    const { saveChatBookingPreview, beginBookingTurn, confirmChatBooking } = await import('../src/calendar/booking-consent');
    const { resolveEventTime } = await import('../src/calendar/wall-time');
    const { fmtDateTime } = await import('../src/utils/date');
    const { checkWeekday } = await import('../src/calendar/weekday-guard');
    // From late on Friday, so the first time offered is after the clocks have changed.
    vi.setSystemTime(startOfDay(friday, zone).getTime() + 20 * 3_600_000);
    const [slot] = await findOpenSlots({ durationMinutes: 30, days: 5 }, 250);
    // The label is all a person sees. Read it back as the clock time they would ask for.
    const [, month, day, clock] = /^\w+, (\w+) (\d+), (.+?)–/.exec(slot.label.replace(/\u202f/g, ' '))!;
    const local = new Date(`${month} ${day} ${friday.slice(0, 4)} ${clock} UTC`).toISOString().slice(0, 19);
    const settings = await import('../src/profile/settings');
    const start = resolveEventTime(local, settings.zone);
    expect(start.iso).toBe(slot.start);
    expect(checkWeekday(slot.label.replace('Mon,', 'Monday'), start.iso).match).toBe(true);
    expect(slot.label.replace(/\u202f/g, ' ')).toContain(fmtDateTime(start.iso).replace(/\u202f/g, ' '));

    const scope = { source: 'gchat' as const, actor: 'users/1', conversation: 'spaces/1' };
    const turn = await beginBookingTurn(scope);
    await saveChatBookingPreview(turn, { source: 'gchat', zoom: 'none', calendar: { title: 'Review', startTime: start.iso, endTime: slot.end, timeZone: settings.zone, attendees: [] } });
    await confirmChatBooking(scope);
    expect([...booked.values()].map(({ start, end }) => ({ start, end }))).toEqual([{ start: { dateTime: slot.start, timeZone: zone }, end: { dateTime: slot.end, timeZone: zone } }]);
  });

  it('holds a weekend reply until Monday morning', async () => {
    use({ timezone: zone });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { localWallOf, startOfDay } = await import('../src/calendar/wall-time');
    const { computeResponseTiming } = await import('../src/scheduling/response-timing');
    const { DEFAULT_CONFIG } = await import('../src/firestore/config');
    const { addDays } = await import('../src/profile/working-days');
    for (const hours of [19, 23, 30, 47, 60, 71]) {   // Friday 7 pm to Sunday 11 pm
      const nowMs = startOfDay(friday, zone).getTime() + hours * 3_600_000;
      const sent = computeResponseTiming({ cfg: DEFAULT_CONFIG, workingDays: days.working as DayKey[], nowMs }).scheduledAt;
      expect(localWallOf(new Date(sent), zone)).toBe(`${addDays(friday, 3)}T08:30:00`);
    }
  });
});

describe('a Sunday to Thursday week', () => {
  const zone = 'Asia/Jerusalem', week: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'sun'];
  beforeEach(() => { use({ timezone: zone, workingDays: week }); days.working = week; });

  it('is the starting value of the saved preferences, with a preference for Sunday allowed', async () => {
    const { DEFAULT_SCHEDULE_PREFERENCES, UserSchedulePreferencesSchema } = await import('../src/preferences/schema');
    expect(DEFAULT_SCHEDULE_PREFERENCES.workingDays).toEqual(week);
    expect(UserSchedulePreferencesSchema.parse({ dayWeights: { sun: 0.9 } }).dayWeights.sun).toBe(0.9);
    expect(UserSchedulePreferencesSchema.safeParse({ workingDays: [] }).success).toBe(false);
  });

  it('offers Sunday, and neither Friday nor Saturday', async () => {
    at('2026-12-03T20:00:00Z');   // Thursday night
    const { findOpenSlots } = await import('../src/calendar/open-slots');
    const labels = (await findOpenSlots({ durationMinutes: 30, days: 7, maxSlots: 30 }, 250)).map(slot => slot.label.slice(0, 3));
    expect([...new Set(labels)]).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu']);
  });

  it('reads "next week" and "this week" as that week', async () => {
    const { parseDateConstraintRegex } = await import('../src/calendar/date-parser');
    const { localDateOf } = await import('../src/calendar/wall-time');
    const read = (text: string, now: string) => {
      const found = parseDateConstraintRegex(text, new Date(now), zone, week)!;
      return [localDateOf(found.searchFrom, zone), found.searchDays];
    };
    expect(read('next week', '2026-12-02T10:00:00Z')).toEqual(['2026-12-06', 5]);
    expect(read('next week', '2026-12-05T10:00:00Z')).toEqual(['2026-12-06', 5]);   // Saturday
    expect(read('this week', '2026-12-05T10:00:00Z')).toEqual(['2026-12-05', 5]);
    expect(read('next week, Sunday or Tuesday', '2026-12-02T10:00:00Z')).toEqual(['2026-12-06', 3]);
  });

  it('checks for conflicts often on Sunday and rarely on Friday', async () => {
    const { _isCorePeriod } = await import('../src/proactive/engine');
    expect(_isCorePeriod(new Date('2026-12-06T08:00:00Z'), week)).toBe(true);
    expect(_isCorePeriod(new Date('2026-12-04T08:00:00Z'), week)).toBe(false);
    expect(_isCorePeriod(new Date('2026-12-06T02:00:00Z'), week)).toBe(false);   // 4 am there
  });

  it('holds a Thursday evening reply until Sunday, not Monday', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { computeResponseTiming } = await import('../src/scheduling/response-timing');
    const { DEFAULT_CONFIG } = await import('../src/firestore/config');
    const sent = (off: boolean) => computeResponseTiming({ cfg: { ...DEFAULT_CONFIG, responseTimingWeekendsOff: off }, workingDays: week, nowMs: Date.parse('2026-12-03T18:00:00Z') }).scheduledAt;
    expect(sent(true)).toBe('2026-12-06T06:30:00.000Z');
    expect(sent(false)).toBe('2026-12-04T06:30:00.000Z');
  });

  it('measures the work day against its own working days', async () => {
    const { buildWorkDayReport, priorWeekdays } = await import('../src/swarm/work-day');
    expect(priorWeekdays('2026-12-07', 3, week)).toEqual(['2026-12-06', '2026-12-03', '2026-12-02']);
    const report = buildWorkDayReport(new Date('2026-12-06T08:00:00Z'), [], new Map(), undefined, week);
    expect([report.today.weekend, report.yesterday.weekend]).toEqual([false, true]);
    expect(report.window).toBe('07:00–18:00 Israel Time');
  });
});

describe('the start of a work week', () => {
  it.each<[DayKey[], number, number]>([
    [['mon', 'tue', 'wed', 'thu', 'fri'], 1, 5], [['mon', 'tue', 'wed', 'thu', 'sun'], 0, 5], [['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], 1, 6],
    [['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], 1, 7], [['mon', 'wed', 'fri'], 1, 5], [['wed'], 3, 1], [['sat', 'sun', 'mon', 'tue', 'wed'], 6, 5],
  ])('%j starts on day %i and runs %i days', async (working, start, span) => {
    const { workWeek } = await import('../src/profile/working-days');
    expect(workWeek(working)).toEqual({ start, span });
  });
});
