/** PM hears from Life which time zone the operator is in, in the answer to his status report, and works on that clock. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({ current: null as any }));
const calendar = vi.hoisted(() => ({ insert: vi.fn(async (_: any) => ({ data: { id: 'e1' } })), get: vi.fn(async () => ({ data: { id: 'e1', status: 'confirmed' } })) }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));
vi.mock('../src/gmail/auth', () => ({ getCalendarApi: () => ({ events: calendar }) }));

import { fakeFirestore } from './helpers/fake-firestore';
import { createCalendarEvent } from '../src/calendar/reader';
import { follow, localIso, sayWhen, zoneAt } from '../src/platform/local-time';
import { findOperator, learnZones } from '../src/platform/whereabouts';
import { homeZone, zone } from '../src/profile/settings';

const LA = 'America/Los_Angeles', T = Date.parse('2026-12-24T20:00:00Z');
beforeEach(() => { fs.current = fakeFirestore(); vi.useFakeTimers({ now: T, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); follow(homeZone); });

it('keeps what Life said, for every server and the dashboard, and nothing else of the answer', async () => {
  await learnZones({ stays: [{ from: T, zone: LA, lat: 1 }, { from: T, zone: 'Mars/Olympus' }, { from: 'x', zone: LA }] });
  expect((await fs.current.db.collection('settings').doc('clock').get()).data()).toEqual({ home: homeZone, stays: [{ from: T, zone: LA }] });
  expect(sayWhen('2026-12-24T21:00:00Z', zone)).toBe('Thu, Dec 24, 1:00 PM PST');
  follow(homeZone);
  await findOperator();
  expect(zoneAt()).toBe(LA);
  for (const said of [undefined, null, {}, { stays: 'LA' }]) await learnZones(said);
  expect(zoneAt()).toBe(LA);
});

it('an invite made on a trip names a real zone, and the moment is the one meant', async () => {
  follow(homeZone, [{ from: T, zone: LA }]);
  await createCalendarEvent({ title: 'Call', startTime: '2026-12-26T18:00:00.000Z', endTime: '2026-12-26T18:30:00.000Z' });
  expect(calendar.insert.mock.calls[0]![0].requestBody).toMatchObject({ start: { dateTime: '2026-12-26T18:00:00.000Z', timeZone: LA }, end: { timeZone: LA } });
  expect(localIso('2026-12-26T18:00:00Z', zone)).toBe('2026-12-26T10:00:00-08:00');
});
