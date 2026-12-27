import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));
const HOUR = 3_600_000, DAY = 24 * HOUR;
// Every hour of the next 40 days is taken. Only the days asked for are returned, as the real calendar does.
vi.mock('../src/calendar/reader', async original => ({
  ...await original<object>(),
  getUpcomingEvents: vi.fn(async (days: number) => Array.from({ length: Math.min(days, 40) }, (_, i) => ({
    id: `busy-${i}`, title: 'Busy', attendees: [], isAllDay: false, calendarName: 'Work', isPrimary: true,
    start: new Date(Date.now() + i * DAY).toISOString(), end: new Date(Date.now() + (i + 1) * DAY).toISOString(),
  }))),
}));

import { findOpenSlots } from '../src/calendar/open-slots';
import { getUpcomingEvents } from '../src/calendar/reader';
import { fakeFirestore } from './helpers/fake-firestore';

beforeEach(() => { vi.clearAllMocks(); fs.current = fakeFirestore(); });

it.each([undefined, 5, 7, 14, 30])('never offers a taken time, however far ahead the search goes (%s days)', async days => {
  expect(await findOpenSlots({ durationMinutes: 30, days }, 250)).toEqual([]);
});

it('reads the calendar up to the end of a window that starts later', async () => {
  const startAfter = new Date(Date.now() + 21 * DAY);
  expect(await findOpenSlots({ durationMinutes: 30, days: 5, startAfter }, 250)).toEqual([]);
  expect(vi.mocked(getUpcomingEvents).mock.calls[0][0]).toBeGreaterThanOrEqual(26);
});

it('offers the days after the busy ones', async () => {
  expect((await findOpenSlots({ durationMinutes: 30, days: 50 }, 250)).length).toBeGreaterThan(0);
});
