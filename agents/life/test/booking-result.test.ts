import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ rows: new Map<string, any>(), failCompletion: false, reads: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ db: {
  collection: (name: string) => ({ doc: (id: string) => ({ path: `${name}/${id}` }) }),
  runTransaction: async (fn: any) => {
    const writes: (() => void)[] = [];
    const result = await fn({
      get: async (ref: any) => { state.reads(); const row = state.rows.get(ref.path); return { exists: !!row, data: () => row && { ...row } }; },
      update: (ref: any, value: any) => {
        if (state.failCompletion && value.resultDelivery === 'done') { state.failCompletion = false; throw new Error('checkpoint failed'); }
        writes.push(() => state.rows.set(ref.path, { ...state.rows.get(ref.path), ...value }));
      },
    });
    writes.forEach(write => write()); return result;
  },
}, admin: {} }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(), cardDocId: (key: string) => `card-${key}` }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
import { deliver } from '../src/comms/deliver';
import { handleBookingConfirmed } from '../src/swarm/scheduling-client';
import { handleSwarmSignal } from '../src/swarm/signal';
const payload = { requestId: 'request-1', eventId: 'event-1', bookedStart: '2026-11-20T15:00:00Z', bookedEnd: '2026-11-20T15:30:00Z', attendeeEmail: 'guest@example.test' };
beforeEach(() => {
  vi.clearAllMocks(); state.rows.clear(); state.failCompletion = false;
  state.rows.set('pendingBookings/request-1', { status: 'confirmed', selectedStart: payload.bookedStart, selectedEnd: payload.bookedEnd, attendeeEmail: payload.attendeeEmail });
  vi.mocked(deliver).mockImplementation(async input => {
    state.rows.set(`feed/card-${input.cardKey}`, { source: 'scheduling' });
    return { feedId: 'fixture', pushed: true, reason: 'fixture' };
  });
});
it('stores and notifies a valid booking only once across repeated callbacks', async () => {
  await handleBookingConfirmed(payload); await handleBookingConfirmed(payload);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(state.rows.get('pendingBookings/request-1')).toMatchObject({ status: 'booked', eventId: payload.eventId, resultDelivery: 'done' });
});
it('uses the durable feed card after delivery succeeded but the completion checkpoint failed', async () => {
  state.failCompletion = true;
  await expect(handleBookingConfirmed(payload)).rejects.toThrow('checkpoint failed');
  await handleBookingConfirmed(payload);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(state.rows.get('pendingBookings/request-1').resultDelivery).toBe('done');
});
it('retries a delivery that never wrote its feed card', async () => {
  vi.mocked(deliver).mockRejectedValueOnce(new Error('feed unavailable'));
  await expect(handleBookingConfirmed(payload)).rejects.toThrow();
  await handleBookingConfirmed(payload); expect(deliver).toHaveBeenCalledTimes(2);
});
it.each([{ attendeeEmail: 'other@example.test' }, { bookedStart: '2026-11-20T16:00:00Z' }, { requestId: 'unknown' }])('rejects a result that does not match the approved request (%j)', async change => {
  await expect(handleBookingConfirmed({ ...payload, ...change })).rejects.toThrow(); expect(deliver).not.toHaveBeenCalled();
});
it('rejects a replacement event for the same request', async () => {
  await handleBookingConfirmed(payload);
  await expect(handleBookingConfirmed({ ...payload, eventId: 'event-2' })).rejects.toThrow(); expect(deliver).toHaveBeenCalledTimes(1);
});
it.each(['rupert-life', 'rupert-pr', undefined])('receiver rejects wrong booking sender %s before state access', async fromAgentId => {
  expect(await handleSwarmSignal({ type: 'BOOKING_CONFIRMED', fromAgentId, payload }, 'fixture-secret', 'fixture-secret')).toMatchObject({ ok: false });
  expect(state.reads).not.toHaveBeenCalled(); expect(deliver).not.toHaveBeenCalled();
});
