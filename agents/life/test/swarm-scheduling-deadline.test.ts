import './fixtures/profile';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendBookingConfirmPush, sendCarBookingConfirmPush } from '../src/comms/push';
import { SignalReader } from '../src/signals/reader';
import { handleSwarmSignal } from '../src/swarm/signal';
import { confirmBooking, handleSchedulingOptions } from '../src/swarm/scheduling-client';

const store = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({
  db: {
    collection: () => ({ doc: () => store }),
    runTransaction: (fn: (tx: unknown) => unknown) => fn({ get: () => store.get(), update: (_ref: unknown, patch: unknown) => store.update(patch) }),
  },
  admin: { firestore: { Timestamp: { fromMillis: (ms: number) => ({ toMillis: () => ms }) } } },
}));
vi.mock('../src/comms/push', () => ({
  sendBookingConfirmPush: vi.fn(),
  sendCarBookingConfirmPush: vi.fn(),
}));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn() } }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const now = Date.parse('2026-11-19T16:00:00Z');
const tenMinutes = 600_000;
const pmDeadline = now + 60_000;
const payload = {
  requestId: 'booking-1',
  slots: [
    { slotId: 'slot-1', start: '2026-11-19T17:00:00Z', end: '2026-11-19T17:30:00Z', label: 'Noon', score: 0.8 },
    { slotId: 'slot-2', start: '2026-11-19T18:00:00Z', end: '2026-11-19T18:30:00Z', label: '1 pm', score: 0.9 },
  ],
};
const defaultBooking = {
  status: 'awaiting_options', hopCount: 0, attendeeEmail: 'fixture@example.test',
  expiresAt: { toMillis: () => now + 1_800_000 },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  store.get.mockResolvedValue({ exists: true, data: () => defaultBooking });
  vi.mocked(SignalReader.current).mockResolvedValue(null);
});

afterEach(() => vi.restoreAllMocks());

function expiresAtWritten(): number {
  expect(store.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    status: 'pending_confirmation', selectedSlotId: 'slot-2',
  }));
  return store.update.mock.calls[0][0].expiresAt.toMillis();
}

it('honors the actual PM deadline passed through the Exchange signal handler', async () => {
  const result = await handleSwarmSignal({
    type: 'SCHEDULING_OPTIONS', commandId: 'options-1', fromAgentId: 'rupert-pm',
    payload: { ...payload, expiresAtMs: pmDeadline },
  }, 'fixture-webhook-secret', 'fixture-webhook-secret');
  expect(result).toEqual({ ok: true });
  expect(expiresAtWritten()).toBe(pmDeadline);
  expect(sendBookingConfirmPush).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    requestId: payload.requestId, slotLabel: '1 pm',
  }));
});

it('keeps the ten-minute cap when PM sends a later deadline', async () => {
  await handleSchedulingOptions({ ...payload, expiresAtMs: now + tenMinutes + 5000 });
  expect(expiresAtWritten()).toBe(now + tenMinutes);
  expect(sendBookingConfirmPush).toHaveBeenCalledOnce();
});

it('retains the local confirmation window for older PM messages without a deadline', async () => {
  await handleSchedulingOptions(payload);
  expect(expiresAtWritten()).toBe(now + tenMinutes);
  expect(sendBookingConfirmPush).toHaveBeenCalledOnce();
});

it.each([now - 1, now, null, undefined, String(pmDeadline), NaN, Infinity, pmDeadline + 0.1])(
  'does not enable a confirmation for an invalid or expired deadline (%j)',
  async expiresAtMs => {
    await handleSchedulingOptions({ ...payload, expiresAtMs });
    expect(store.update).not.toHaveBeenCalled();
    expect(SignalReader.current).not.toHaveBeenCalled();
    expect(sendBookingConfirmPush).not.toHaveBeenCalled();
    expect(sendCarBookingConfirmPush).not.toHaveBeenCalled();
  },
);

it('does not send a push when the deadline passes during the location lookup', async () => {
  vi.mocked(SignalReader.current).mockImplementation(async () => {
    vi.mocked(Date.now).mockReturnValue(pmDeadline);
    return null;
  });
  await handleSchedulingOptions({ ...payload, expiresAtMs: pmDeadline });
  expect(expiresAtWritten()).toBe(pmDeadline);
  expect(sendBookingConfirmPush).not.toHaveBeenCalled();
  expect(sendCarBookingConfirmPush).not.toHaveBeenCalled();
});

it('cannot confirm at the persisted deadline', async () => {
  store.get.mockResolvedValue({
    exists: true,
    data: () => ({ ...defaultBooking, status: 'pending_confirmation', expiresAt: { toMillis: () => now } }),
  });
  await expect(confirmBooking(payload.requestId)).resolves.toEqual({ ok: false, error: 'Confirmation window expired' });
  expect(store.update).toHaveBeenCalledExactlyOnceWith({ status: 'aborted' });
});
