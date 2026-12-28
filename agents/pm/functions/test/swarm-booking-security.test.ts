import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const store = await vi.hoisted(async () => (await import('./helpers/booking-transaction-fixture')).bookingTransactionFixture());
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ db: store.db, admin: {} }));
vi.mock('../src/calendar/reader', () => ({
  CalendarInsertRejected: class extends Error {},
  getUpcomingEvents: vi.fn(async () => []), findAvailableSlots: vi.fn(() => []),
  findCalendarBookingEvent: vi.fn(async () => null),
  createCalendarEvent: vi.fn(async (event, input) => {
    await input.beforeInsert();
    return { id: input.id, start: event.startTime, end: event.endTime, title: event.title, htmlLink: '' };
  }),
}));
vi.mock('../src/calendar/scorer', () => ({ scoreSlots: vi.fn(() => []), selectWithSpread: vi.fn(() => []) }));
vi.mock('../src/firestore/config', () => ({ getConfig: vi.fn(async () => ({ bookingRecoveryEnabled: false })) }));
vi.mock('../src/preferences/store', () => ({ getSchedulePreferences: vi.fn(async () => ({ workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'] })) }));
vi.mock('../src/firestore/db', () => ({ getClickUpListsMap: vi.fn(async () => ({})) }));
vi.mock('../src/swarm/exchange-client', () => ({ EXCHANGE_URL: 'https://exchange.invalid', _recordExchangeHealth: vi.fn() }));
vi.mock('../src/swarm/se-commands', () => ({ isLifeToPmType: (type: string) => ['CLICKUP_QUERY', 'WORK_ALERTS_QUERY', 'VOICE_UPDATED'].includes(type), runLifeToPmCommand: vi.fn(async () => ({ reply: {} })), SeCommandRejected: class extends Error {} }));
import { handleSwarmWebhook } from '../src/swarm/webhook';
import { createCalendarEvent, getUpcomingEvents } from '../src/calendar/reader';
import { selectWithSpread } from '../src/calendar/scorer';
import { getConfig } from '../src/firestore/config';
import { getClickUpListsMap } from '../src/firestore/db';
import { PROPOSAL_TTL_MS } from '../src/swarm/booking-proposals';
import { advanceBookingAfterWrite, bookingId } from '../src/calendar/booking-operations';
import { runLifeToPmCommand } from '../src/swarm/se-commands';
const request = { requestId: 'request-123', attendeeEmail: 'guest@example.com', attendeeName: 'Guest', durationMinutes: 30, windowStart: '2026-11-20', windowEnd: '2026-11-20', requestedTime: '2026-11-20T15:00:00Z', title: 'Review', context: 'Project review' };
const confirmation = { requestId: request.requestId, slotId: 'slot_explicit_st-123', slotStart: '2026-11-20T15:00:00.000Z', slotEnd: '2026-11-20T15:30:00.000Z', attendeeEmail: request.attendeeEmail, attendeeName: request.attendeeName, durationMinutes: 30, title: request.title, context: request.context };
let outbound: ReturnType<typeof vi.fn>;
async function deliver(type: string, payload: unknown, fromAgentId: unknown = 'rupert-life') {
  const output = { status: 0, body: undefined as unknown };
  const response = { status(code: number) { output.status = code; return response; }, json(body: unknown) { output.body = body; } };
  await handleSwarmWebhook({ method: 'POST', headers: { 'x-webhook-secret': 'fixture-secret' }, body: { commandId: 'command-1', type, payload, fromAgentId } }, response);
  return output;
}
beforeEach(() => {
  vi.clearAllMocks(); store.reset();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-19T12:00:00Z'));
  vi.stubEnv('SWARM_WEBHOOK_SECRET', 'fixture-secret'); vi.stubEnv('SWARM_API_KEY', 'fixture-key');
  outbound = vi.fn(async () => Response.json({ status: 'accepted' })); vi.stubGlobal('fetch', outbound);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('real receiver and scheduler boundary', () => {
  for (const type of ['SCHEDULING_REQUEST', 'BOOKING_CONFIRM', 'TICKET_CREATE', 'CLICKUP_QUERY', 'WORK_ALERTS_QUERY', 'VOICE_UPDATED']) {
    for (const sender of ['rupert-pr', 'rupert-pm', 'rupert-otto', 'rupert-dev', null, ['rupert-life']]) {
      it(`rejects ${type} from ${JSON.stringify(sender)} before provider work`, async () => {
        expect((await deliver(type, request, sender)).status).toBe(403);
        for (const call of [getConfig, getClickUpListsMap, createCalendarEvent, runLifeToPmCommand, outbound]) expect(call).not.toHaveBeenCalled();
        expect(store.read(`swarmBookingProposals/${request.requestId}`)).toBeUndefined();
      });
    }
  }
  it('accepts the exact proposal and completes the callback through writes with scheduled recovery off', async () => {
    expect((await deliver('SCHEDULING_REQUEST', request)).status).toBe(200);
    expect(JSON.parse(outbound.mock.calls[0][1].body).payload.expiresAtMs).toBe(Date.now() + PROPOSAL_TTL_MS);
    const confirmed = await deliver('BOOKING_CONFIRM', confirmation);
    expect(confirmed).toMatchObject({ status: 200, body: { reply: { booked: true, followUpPending: true, needsReview: false } } });
    expect(createCalendarEvent).toHaveBeenCalledExactlyOnceWith({ title: request.title, startTime: confirmation.slotStart, endTime: confirmation.slotEnd, timeZone: 'America/New_York', attendees: [request.attendeeEmail], description: request.context }, expect.objectContaining({ id: expect.any(String), beforeInsert: expect.any(Function) }));
    const id = bookingId('swarm', request.requestId);
    const path = `bookingOperations/${id}`;
    const projection = store.read(path);
    expect(projection?.stage).toBe('projection');
    await Promise.all([advanceBookingAfterWrite(id, projection), advanceBookingAfterWrite(id, projection)]);
    expect(store.read(path)?.stage).toBe('exchange');
    await advanceBookingAfterWrite(id, projection);
    expect(outbound).toHaveBeenCalledOnce();
    const exchange = store.read(path);
    await Promise.all([advanceBookingAfterWrite(id, exchange), advanceBookingAfterWrite(id, exchange)]);
    expect(store.read(path)?.stage).toBe('done');
    expect(outbound).toHaveBeenCalledTimes(2);
    expect(JSON.parse(outbound.mock.calls[1][1].body)).toMatchObject({
      type: 'BOOKING_CONFIRMED', idempotencyKey: `pm-booking-confirmed-${id}`,
      payload: { requestId: request.requestId, eventId: id, bookedStart: confirmation.slotStart, bookedEnd: confirmation.slotEnd },
    });
    expect(createCalendarEvent).toHaveBeenCalledOnce();
  });
  it('supports personal blocks with no attendee or optional text', async () => {
    const personal = { ...request, attendeeEmail: '', attendeeName: undefined, title: undefined, context: undefined };
    const confirm = { ...confirmation, attendeeEmail: '', attendeeName: undefined, title: undefined, context: undefined };
    expect((await deliver('SCHEDULING_REQUEST', personal)).status).toBe(200);
    expect((await deliver('BOOKING_CONFIRM', confirm)).status).toBe(200);
    expect(createCalendarEvent).toHaveBeenCalledWith(expect.objectContaining({ attendees: [], title: 'Focus Block' }), expect.anything());
  });
  it('persists generated options before delivery', async () => {
    vi.mocked(selectWithSpread).mockReturnValueOnce([{ start: confirmation.slotStart, end: confirmation.slotEnd, label: 'Friday', score: 1 }] as any);
    outbound.mockImplementation(async () => { expect(!!store.read(`swarmBookingProposals/${request.requestId}`)).toBe(true); return Response.json({ status: 'accepted' }); });
    expect((await deliver('SCHEDULING_REQUEST', { ...request, requestedTime: undefined })).status).toBe(200);
    expect(getUpcomingEvents).toHaveBeenCalled();
    expect((await deliver('BOOKING_CONFIRM', { ...confirmation, slotId: 'slot_0_st-123' })).status).toBe(200);
  });
  it('rejects missing proposals', async () => {
    expect((await deliver('BOOKING_CONFIRM', confirmation)).status).toBe(409); expect(createCalendarEvent).not.toHaveBeenCalled();
  });
  it('does not replay an unversioned proposal written before durable booking operations', async () => {
    store.seed(`swarmBookingProposals/${request.requestId}`, {
      request, expiresAtMs: Date.now() + PROPOSAL_TTL_MS,
      slots: [{ slotId: confirmation.slotId, start: confirmation.slotStart, end: confirmation.slotEnd }],
    });
    expect((await deliver('BOOKING_CONFIRM', confirmation)).status).toBe(409);
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });
  for (const [field, value] of Object.entries({ slotId: 'invented', requestId: 'other', attendeeEmail: 'other@example.com', attendeeName: 'Other', title: 'Changed', context: 'Changed' })) {
    it(`rejects changed ${field}`, async () => {
      await deliver('SCHEDULING_REQUEST', request);
      expect((await deliver('BOOKING_CONFIRM', { ...confirmation, [field]: value })).status).toBe(409); expect(createCalendarEvent).not.toHaveBeenCalled();
    });
  }
  for (const change of [{ slotStart: '2026-11-20T16:00:00.000Z', slotEnd: '2026-11-20T16:30:00.000Z' }, { durationMinutes: 60, slotEnd: '2026-11-20T16:00:00.000Z' }]) {
    it('rejects changed slot times or duration', async () => {
      await deliver('SCHEDULING_REQUEST', request);
      expect((await deliver('BOOKING_CONFIRM', { ...confirmation, ...change })).status).toBe(409); expect(createCalendarEvent).not.toHaveBeenCalled();
    });
  }
  it('expires at the exact deadline', async () => {
    await deliver('SCHEDULING_REQUEST', request); vi.mocked(Date.now).mockReturnValue(Date.now() + PROPOSAL_TTL_MS);
    expect((await deliver('BOOKING_CONFIRM', confirmation)).status).toBe(409); expect(createCalendarEvent).not.toHaveBeenCalled();
  });
  it('request id reuse cannot overwrite or extend a proposal', async () => {
    await deliver('SCHEDULING_REQUEST', request); const original = store.read(`swarmBookingProposals/${request.requestId}`);
    expect((await deliver('SCHEDULING_REQUEST', { ...request, title: 'Replacement' })).status).toBe(409);
    expect(store.read(`swarmBookingProposals/${request.requestId}`)).toEqual(original); expect(outbound).toHaveBeenCalledTimes(1);
  });
  it('replays the exact saved slots and original deadline after failed options delivery', async () => {
    outbound.mockResolvedValueOnce(Response.json({ status: 'dead' }));
    expect((await deliver('SCHEDULING_REQUEST', request)).status).toBe(503);
    const initial = JSON.parse(outbound.mock.calls[0][1].body);
    vi.mocked(Date.now).mockReturnValue(Date.now() + 60_000);
    expect((await deliver('SCHEDULING_REQUEST', request)).status).toBe(200);
    const retry = JSON.parse(outbound.mock.calls[1][1].body);
    expect(retry.payload).toEqual(initial.payload);
    expect(retry.idempotencyKey).not.toBe(initial.idempotencyKey);
    expect(getConfig).toHaveBeenCalledOnce();
  });

  it.each(['noon', '5:30 p.m.', '99:99', '13pm', 'tomorrow-ish'])('uses slot finding for an unparseable time (%s)', async requestedTime => {
    vi.mocked(selectWithSpread).mockReturnValueOnce([{ start: confirmation.slotStart, end: confirmation.slotEnd, label: 'Friday', score: 1 }] as any);
    expect((await deliver('SCHEDULING_REQUEST', { ...request, requestedTime })).status).toBe(200);
    expect(getUpcomingEvents).toHaveBeenCalledOnce();
  });
  it('storage write failure prevents advertising unbound options', async () => {
    store.failures.create = true; expect((await deliver('SCHEDULING_REQUEST', request)).status).toBe(500); expect(outbound).not.toHaveBeenCalled();
  });
  it('storage read failure prevents booking', async () => {
    store.failures.read = true; expect((await deliver('BOOKING_CONFIRM', confirmation)).status).toBe(500); expect(createCalendarEvent).not.toHaveBeenCalled();
  });
  for (const payload of [null, [], {}, { ...request, durationMinutes: '30' }, { ...request, durationMinutes: 0 }, { ...request, requestId: '../x' }, { ...request, attendeeEmail: 'invalid' }, { ...request, requestedTime: 900 }, { ...request, windowStart: '2026-02-30' }, { ...request, windowEnd: '2026-11-19' }, { ...request, windowEnd: '2027-01-01' }]) {
    it(`rejects malformed request ${JSON.stringify(payload)}`, async () => {
      expect((await deliver('SCHEDULING_REQUEST', payload)).status).toBe(400); expect(getConfig).not.toHaveBeenCalled(); expect(outbound).not.toHaveBeenCalled();
    });
  }
  it('rejects malformed booking times before calendar work', async () => {
    expect((await deliver('BOOKING_CONFIRM', { ...confirmation, slotEnd: confirmation.slotStart })).status).toBe(400); expect(createCalendarEvent).not.toHaveBeenCalled();
  });
  it('preserves valid Life ticket creation', async () => {
    vi.stubEnv('CLICKUP_API_TOKEN', 'fixture-clickup');
    vi.mocked(getClickUpListsMap).mockResolvedValueOnce({ project: { id: 'project', clickupListId: '123' } } as any);
    outbound.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'task-1', url: 'https://clickup.invalid/task-1' }) });
    expect((await deliver('TICKET_CREATE', { requestId: 'ticket-1', title: 'Follow up', listKey: 'project' })).status).toBe(200);
    expect(outbound.mock.calls[0][0]).toBe('https://api.clickup.com/api/v2/list/123/task');
    expect(JSON.parse(outbound.mock.calls[1][1].body).type).toBe('TICKET_CREATED');
  });
  it('rejects malformed tickets before ClickUp work', async () => {
    expect((await deliver('TICKET_CREATE', { requestId: 'r', title: '', priority: 99 })).status).toBe(400); expect(getClickUpListsMap).not.toHaveBeenCalled(); expect(outbound).not.toHaveBeenCalled();
  });
});
