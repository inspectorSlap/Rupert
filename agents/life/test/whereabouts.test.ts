/** Life works out the time zone from the location the phone reports, and tells PM the zone and never the place. */
import './fixtures/profile';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  return makeFakeFirestore();
});
vi.mock('../src/exchange/subscriber', () => ({ handleAgentStatusSummary: async () => {}, handleAgentAlert: async () => {} }));

import { db } from '../src/firestore/admin';
import { follow, HERE, sayWhen, zoneAt } from '../src/platform/local-time';
import { findOperator, noteZone } from '../src/platform/whereabouts';
import { settings } from '../src/profile/settings';
import { handleSwarmSignal } from '../src/swarm/signal';

const HOME = settings.static.timezone, T = Date.parse('2026-12-24T20:00:00Z');
const phone = () => db.collection('devices').doc('primary');
beforeEach(() => vi.useFakeTimers({ now: T, toFake: ['Date'] }));
afterEach(() => { vi.useRealTimers(); follow(HOME); });

it('two fixes in another zone move the clock from the first, and the rest of the phone record is kept', async () => {
  await phone().set({ location: { atHome: false }, pushToken: 'kept' });
  await noteZone(34.05, -118.24, T - 60_000);
  expect(zoneAt()).toBe(HOME);
  await noteZone(34.06, -118.25, T);
  expect((await phone().get()).data()).toEqual({ location: { atHome: false }, pushToken: 'kept', clock: { home: HOME, stays: [{ from: T - 60_000, zone: 'America/Los_Angeles' }], maybe: null } });
  expect(sayWhen(T, HERE, 'time')).toBe('12:00 PM PST');

  follow(HOME);   // another server, that hasn't heard
  await findOperator();
  expect(zoneAt()).toBe('America/Los_Angeles');
});

it("PM's report is answered with the zones and no place; nobody else's is", async () => {
  await phone().set({ location: { lat: 34.05, lng: -118.24 }, clock: { home: HOME, stays: [{ from: T, zone: 'America/Los_Angeles' }] } });
  const report = (fromAgentId: string) => handleSwarmSignal({ type: 'AGENT_STATUS_SUMMARY', fromAgentId, payload: { sourceAgent: 'x' } } as never, 's', 's');
  expect(await report('rupert-pm')).toEqual({ ok: true, reply: { stays: [{ from: T, zone: 'America/Los_Angeles' }] } });
  expect(await report('rupert-home')).toEqual({ ok: true });
  expect(await handleSwarmSignal({ type: 'AGENT_STATUS_SUMMARY', fromAgentId: 'rupert-pm', payload: {} } as never, 's', 'wrong')).toMatchObject({ ok: false });
});
