import './fixtures/profile';
import { beforeEach, expect, it, describe, vi } from 'vitest';
import { abortBooking, confirmBooking, confirmOutcome, requestAvailability } from '../src/swarm/scheduling-client';

const store = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), set: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({
  db: {
    collection: () => ({ doc: () => store }),
    runTransaction: (fn: (tx: unknown) => unknown) => fn({ get: () => store.get(), update: (_ref: unknown, patch: unknown) => store.update(patch) }),
  },
  admin: { firestore: { Timestamp: { fromMillis: (ms: number) => ({ toMillis: () => ms }), fromDate: (d: Date) => ({ toMillis: () => d.getTime() }), now: () => ({ toMillis: () => 0 }) } } },
}));
vi.mock('../src/exchange/key', () => ({ exchangeApiKey: async () => 'fixture-key' }));
vi.mock('../src/comms/push', () => ({ sendBookingConfirmPush: vi.fn(), sendCarBookingConfirmPush: vi.fn() }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn() }));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn() } }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const now = Date.parse('2026-11-20T16:00:00Z');
const pending = {
  status: 'pending_confirmation', hopCount: 0, attendeeEmail: 'fixture@example.test', durationMinutes: 30,
  selectedSlotId: 'slot-1', selectedStart: '2026-11-20T17:00:00Z', selectedEnd: '2026-11-20T17:30:00Z',
  expiresAt: { toMillis: () => now + 300_000 },
};
const respond = (ok: boolean, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => body })));
const withStatus = (status: string) => store.get.mockResolvedValue({ exists: true, get: (k: string) => (k === 'status' ? status : undefined), data: () => ({ ...pending, status }) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  store.get.mockResolvedValue({ exists: true, get: (k: string) => (pending as any)[k], data: () => pending });
});

describe('confirmOutcome', () => {
  it('reads PM refusing through a 200', () => {
    expect(confirmOutcome(true, { commandId: 'c', status: 'dead', error: 'proposal expired' })).toEqual({ kind: 'refused', reason: 'proposal expired' });
  });
  it("reads PM's reply", () => {
    expect(confirmOutcome(true, { status: 'accepted', reply: { booked: true, needsReview: false } })).toEqual({ kind: 'accepted', booked: true, needsReview: false });
    expect(confirmOutcome(true, { status: 'accepted', reply: { booked: false, needsReview: true } })).toEqual({ kind: 'accepted', booked: false, needsReview: true });
  });
  it('a duplicate means an earlier attempt got through: never "nothing was booked"', () => {
    expect(confirmOutcome(true, { commandId: 'c', status: 'duplicate' })).toEqual({ kind: 'accepted', booked: false, needsReview: false });
  });
  it('a non-2xx, an unreadable body or an unknown status never got through', () => {
    expect(confirmOutcome(false, { status: 'accepted' })).toEqual({ kind: 'unsent' });
    expect(confirmOutcome(true, null)).toEqual({ kind: 'unsent' });
    expect(confirmOutcome(true, { status: 'pending' })).toEqual({ kind: 'unsent' });
  });
});

describe('confirmBooking', () => {
  it('PM refused: Operator is told, and the booking is aborted with the reason, never left "confirmed"', async () => {
    respond(true, { status: 'dead', error: 'proposal expired' });
    await expect(confirmBooking('b1')).resolves.toEqual({ ok: false, error: 'PM did not book it: proposal expired' });
    expect(store.update).toHaveBeenNthCalledWith(1, { status: 'confirmed' });
    expect(store.update).toHaveBeenNthCalledWith(2, { status: 'aborted', pmRefusal: 'proposal expired' });
  });
  it('the Exchange unreachable: back to awaiting Operator, so he can confirm again', async () => {
    respond(false, null);
    const r = await confirmBooking('b1');
    expect(r.ok).toBe(false);
    expect(store.update).toHaveBeenLastCalledWith({ status: 'pending_confirmation' });
  });
  it('PM parked it for review: ok, but said so', async () => {
    respond(true, { status: 'accepted', reply: { booked: false, needsReview: true } });
    const r = await confirmBooking('b1');
    expect(r).toMatchObject({ ok: true, needsReview: true });
    expect(store.update).toHaveBeenLastCalledWith({ pmNeedsReview: true });
  });
  it('PM booked it: ok', async () => {
    respond(true, { status: 'accepted', reply: { booked: true, needsReview: false } });
    await expect(confirmBooking('b1')).resolves.toEqual({ ok: true });
  });
});

describe('abortBooking (Skip)', () => {
  it.each(['awaiting_options', 'pending_confirmation'])('stops a booking not yet confirmed (%s)', async s => {
    withStatus(s);
    await expect(abortBooking('b1')).resolves.toEqual({ ok: true });
    expect(store.update).toHaveBeenCalledExactlyOnceWith({ status: 'aborted' });
  });
  it('refuses after Confirm: PM is booking it, and aborting would orphan the event', async () => {
    withStatus('confirmed');
    await expect(abortBooking('b1')).resolves.toEqual({ ok: false, error: 'Already confirmed: PM is booking it.' });
    expect(store.update).not.toHaveBeenCalled();
  });
  it('refuses once booked', async () => {
    withStatus('booked');
    await expect(abortBooking('b1')).resolves.toMatchObject({ ok: false });
    expect(store.update).not.toHaveBeenCalled();
  });
});

describe('requestAvailability', () => {
  const params = { attendeeEmail: 'fixture@example.test', durationMinutes: 30, windowStart: '2026-11-20', windowEnd: '2026-11-21' };
  it('PM refusing the request aborts it and says why, instead of leaving Operator waiting for options', async () => {
    respond(true, { status: 'dead', error: 'schema: requestedTime' });
    const r = await requestAvailability(params as any);
    expect(r.refused).toBe('schema: requestedTime');
    expect(store.update).toHaveBeenLastCalledWith({ status: 'aborted', pmRefusal: 'schema: requestedTime' });
  });
  it('taken: no refusal, nothing aborted', async () => {
    respond(true, { status: 'accepted' });
    const r = await requestAvailability(params as any);
    expect(r.refused).toBeUndefined();
    expect(store.update).not.toHaveBeenCalled();
  });
});
