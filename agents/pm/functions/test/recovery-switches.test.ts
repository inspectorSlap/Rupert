import { beforeEach, expect, it, vi } from 'vitest';
import { getConfig, DEFAULT_CONFIG } from '../src/firestore/config';
import { runCompletionDraftSweep, runQueuedDraft } from '../src/clickup/webhook';
import { recoverBookingOperations } from '../src/calendar/booking-operations';
import { completionDraftWorker, recoverCalendarBookings, recoverCompletionDrafts } from '../src/index';
import { fakeFirestore } from './helpers/fake-firestore';
// The job wrapper keeps a record of each run. Without a database here it looks for a real one, which can take longer than a
// test may.
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));
vi.mock('../src/firestore/config', async original => ({ ...await original<object>(), getConfig: vi.fn() }));
vi.mock('../src/clickup/webhook', async original => ({ ...await original<object>(), runCompletionDraftSweep: vi.fn(), runQueuedDraft: vi.fn() }));
vi.mock('../src/calendar/booking-operations', async original => ({ ...await original<object>(), recoverBookingOperations: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); fs.current = fakeFirestore(); vi.mocked(getConfig).mockResolvedValue(DEFAULT_CONFIG); });
const event = { scheduleTime: new Date(0).toISOString() };
it('runs the completion recovery worker by default and leaves booking recovery opt-in', async () => {
  await recoverCalendarBookings.run(event);
  await recoverCompletionDrafts.run(event);
  expect(recoverBookingOperations).not.toHaveBeenCalled();
  expect(runCompletionDraftSweep).toHaveBeenCalledOnce();
});
it('honors an explicit false for completion recovery independently of booking', async () => {
  vi.mocked(getConfig).mockResolvedValue({ ...DEFAULT_CONFIG, bookingRecoveryEnabled: true, completionDraftRecoveryEnabled: false });
  await recoverCalendarBookings.run(event);
  await recoverCompletionDrafts.run(event);
  expect(recoverBookingOperations).toHaveBeenCalledOnce();
  expect(runCompletionDraftSweep).not.toHaveBeenCalled();
});
it('malformed legacy switch values do not activate workers', async () => {
  vi.mocked(getConfig).mockResolvedValue({ ...DEFAULT_CONFIG, bookingRecoveryEnabled: 'true', completionDraftRecoveryEnabled: 1 } as never);
  await recoverCalendarBookings.run(event); await recoverCompletionDrafts.run(event);
  expect(recoverBookingOperations).not.toHaveBeenCalled(); expect(runCompletionDraftSweep).not.toHaveBeenCalled();
});
const queued = (claim: object) => completionDraftWorker.run({ data: { data: () => claim } } as never);
const pending = { namespace: 'draft', state: 'pending', job: { taskId: 't1', triggerStatus: 'complete', messageId: 'm1' } };
it('writes a draft as soon as it is queued, and only then', async () => {
  await queued(pending);
  expect(runQueuedDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId: 't1', triggerStatus: 'complete', messageId: 'm1' }));
  await queued({ ...pending, state: 'preparing' });
  await queued({ ...pending, namespace: 'chat-draft' });
  await queued({ namespace: 'draft', state: 'pending' });
  expect(runQueuedDraft).toHaveBeenCalledOnce();
});
it('writes no queued draft while completion recovery is off', async () => {
  vi.mocked(getConfig).mockResolvedValue({ ...DEFAULT_CONFIG, completionDraftRecoveryEnabled: false });
  await queued(pending);
  expect(runQueuedDraft).not.toHaveBeenCalled();
});
