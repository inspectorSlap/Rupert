import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const store = await vi.hoisted(async () => (await import('./helpers/booking-transaction-fixture')).bookingTransactionFixture());
vi.mock('../src/firestore/admin', () => ({
  db: store.db, admin: { firestore: { Timestamp: { now: () => 123 } } },
}));
vi.mock('../src/gchat/proactive', () => ({ getRupertChatSpace: vi.fn(async () => null), sendProactiveChatMessage: vi.fn() }));
vi.mock('../src/calendar/reader', () => ({
  CalendarInsertRejected: class extends Error {}, createCalendarEvent: vi.fn(), findCalendarBookingEvent: vi.fn(), updateCalendarEventLocation: vi.fn(),
}));
vi.mock('../src/firestore/db', () => ({
  createCalendarBooking: vi.fn(), saveDraftRecord: vi.fn(), updateCalendarBookingZoom: vi.fn(), updatePendingMeetingStatus: vi.fn(), ticketReplyInThread: vi.fn(async () => false),
}));
vi.mock('../src/gmail/drafts', () => ({
  createEmailDraft: vi.fn(), draftDeliveryFields: (draft: Record<string, unknown>) => ({ draftId: draft.draftId, draftUrl: draft.draftUrl }),
  GmailDraftRejected: class extends Error {},
}));
vi.mock('../src/gmail/reader', () => ({ fetchEmailByMessageId: vi.fn(async () => null) }));
vi.mock('../src/skills/pangram-check', () => ({ scoreDraftAsync: vi.fn() }));
vi.mock('../src/personas/extractor', () => ({ extractPersona: vi.fn() }));
vi.mock('../src/calendar/holds', () => ({ releaseHoldsByMeeting: vi.fn() }));
vi.mock('../src/zoom/client', () => ({ createZoomMeeting: vi.fn(), ZoomCreateRejected: class extends Error {} }));
vi.mock('../src/swarm/exchange-client', () => ({ EXCHANGE_URL: 'https://exchange.example.test' }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
import { createCalendarEvent, findCalendarBookingEvent, updateCalendarEventLocation, type CreatedEvent } from '../src/calendar/reader';
import { createEmailDraft, GmailDraftRejected } from '../src/gmail/drafts';
import { saveDraftRecord, ticketReplyInThread, updatePendingMeetingStatus } from '../src/firestore/db';
import { getRupertChatSpace, sendProactiveChatMessage } from '../src/gchat/proactive';
import { releaseHoldsByMeeting } from '../src/calendar/holds';
import { createZoomMeeting } from '../src/zoom/client';
import { approveDashboardBooking, beginBookingTurn, bookingMeetingDetails, confirmChatBooking, saveChatBookingPreview } from '../src/calendar/booking-consent';
import { advanceBookingAfterWrite, approveBooking, bookingId, recoverBookingOperations, resolveBookingReview, runBookingOperation, type BookingDetails } from '../src/calendar/booking-operations';

const now = Date.parse('2026-11-19T15:00:00Z');
const local = { source: 'gchat', actor: 'users/123', conversation: 'spaces/a/threads/a' } as const;
const calendar = { title: 'Review A', startTime: '2026-11-19T16:00:00Z', endTime: '2026-11-19T16:30:00Z', attendees: ['a@example.com'] };
const details: BookingDetails = { source: 'gchat', calendar, zoom: 'meeting' };
const actual = new Map<string, CreatedEvent>();
const post = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  store.reset();
  actual.clear();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.stubEnv('SWARM_API_KEY', 'test-key');
  vi.stubGlobal('fetch', post);
  vi.mocked(findCalendarBookingEvent).mockImplementation(async id => actual.get(id) ?? null);
  vi.mocked(createCalendarEvent).mockImplementation(async (input, booking) => {
    await booking!.beforeInsert();
    const event = { id: booking!.id, title: input.title, start: input.startTime, end: input.endTime, htmlLink: 'https://calendar.example.test/event' };
    actual.set(event.id, event);
    return event;
  });
  vi.mocked(createZoomMeeting).mockImplementation(async input => {
    await input.beforeCreate?.();
    return { meetingId: input.topic, joinUrl: `https://zoom.us/j/${input.topic.endsWith('A') ? '111' : '222'}` };
  });
  vi.mocked(createEmailDraft).mockImplementation(async input => {
    await input.beforeDelivery?.();
    return { draftId: input.toEmail, draftUrl: 'https://gmail.example.test/draft', body: 'Confirmed', subject: input.subject, toEmail: input.toEmail, delivery: 'draft' };
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function preview(scope = local, spec = details) {
  const turn = await beginBookingTurn(scope);
  return saveChatBookingPreview(turn, spec);
}
async function meeting(id: string, name: string) {
  const meeting = {
    status: 'pending', fromEmail: `${name.toLowerCase()}@example.com`, fromName: name, subject: `Review ${name}`,
    messageId: `message-${name}`, threadId: `thread-${name}`, createdAt: { toMillis: () => now },
    proposedSlots: [{ start: calendar.startTime, end: calendar.endTime, label: 'Available' }],
    durationMinutes: 30, dateConstraints: '', notes: '',
  } as const;
  store.seed(`pendingMeetings/${id}`, meeting);
  return { ...meeting, proposedSlots: [...meeting.proposedSlots] };
}
async function drain(id: string, maxStages = 7) {
  for (let i = 0; i < maxStages; i++) await runBookingOperation(id);
}

describe('chat consent and booking ownership', () => {
  it('cannot confirm another actor, source, or conversation, and supersedes on a later non-confirmation', async () => {
    const id = await preview();
    await expect(confirmChatBooking({ ...local, actor: 'users/999' }, id)).resolves.toBeNull();
    await expect(confirmChatBooking({ ...local, source: 'dashboard' }, id)).resolves.toBeNull();
    await expect(confirmChatBooking({ ...local, conversation: 'spaces/a/threads/b' }, id)).resolves.toBeNull();
    await beginBookingTurn(local);
    await expect(confirmChatBooking(local)).resolves.toBeNull();
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('rejects approval of an expired preview and cannot save an older turn over a new one', async () => {
    const old = await beginBookingTurn(local);
    const id = await preview();
    await expect(saveChatBookingPreview(old, details)).rejects.toThrow('superseded');
    vi.mocked(Date.now).mockReturnValue(now + 240_000);
    await expect(confirmChatBooking(local, id)).resolves.toBeNull();
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('binds concurrent approval and duplicates to a single event', async () => {
    const id = await preview();
    const [a, b] = await Promise.all([confirmChatBooking(local, id), confirmChatBooking(local)]);
    expect(a!.operationId).toBe(b!.operationId);
    expect([a!.event, b!.event].some(Boolean)).toBe(true);
    expect(store.conflicts).toBeGreaterThan(0);
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
    expect((await confirmChatBooking(local))?.event?.id).toBe(a!.operationId);
  });

  it('rejects stale dashboard slot details and changed or closed preview meetings', async () => {
    const doc = await meeting('meeting-1', 'A');
    await expect(approveDashboardBooking('meeting-1', 1, '2026-11-19T17:00:00Z', calendar.endTime)).rejects.toThrow('changed');
    const turn = await beginBookingTurn(local);
    const previewId = await saveChatBookingPreview(turn, { ...details, meeting: bookingMeetingDetails('meeting-1', doc) }, doc);
    store.seed('pendingMeetings/meeting-1', { ...doc, status: 'declined' });
    await expect(confirmChatBooking(local, previewId)).rejects.toThrow('no longer active');
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('shares the pending meeting operation across dashboard and chat', async () => {
    const doc = await meeting('meeting-1', 'A');
    const turn = await beginBookingTurn(local);
    const previewId = await saveChatBookingPreview(turn, { ...details, meeting: bookingMeetingDetails('meeting-1', doc) }, doc);
    const result = await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime);
    await expect(confirmChatBooking(local, previewId)).rejects.toThrow('different booking');
    expect((await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime)).event?.id).toBe(result.event?.id);
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
  });

  it('allows fresh dashboard approval for a queued request but rejects it after the age limit', async () => {
    const doc = await meeting('meeting-1', 'A');
    store.seed('pendingMeetings/meeting-1', { ...doc, status: 'superseded' });
    await expect(approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime))
      .resolves.toMatchObject({ event: { title: 'Review A' } });
    store.seed('pendingMeetings/meeting-2', { ...doc, status: 'superseded', createdAt: { toMillis: () => now - 8 * 86_400_000 } });
    await expect(approveDashboardBooking('meeting-2', 1, calendar.startTime, calendar.endTime)).rejects.toThrow('no longer active');
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
  });
});

describe('durable booking and follow-up recovery', () => {
  it('retries a failure before Calendar insert and then recovers lost local success by stable provider ID', async () => {
    await preview();
    vi.mocked(findCalendarBookingEvent).mockRejectedValueOnce(new Error('GET unavailable'));
    const initial = await confirmChatBooking(local);
    expect(initial?.event).toBeUndefined();
    expect(createCalendarEvent).not.toHaveBeenCalled();
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    store.failures.eventResultWrite = true;
    await runBookingOperation(initial!.operationId);
    expect(actual.has(initial!.operationId)).toBe(true);
    vi.mocked(Date.now).mockReturnValue(now + 120_000);
    const recovered = await runBookingOperation(initial!.operationId);
    expect(recovered.event?.id).toBe(initial!.operationId);
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
  });

  it('only reconciles an uncertain Calendar insert and never submits an alternate insertion', async () => {
    await preview();
    vi.mocked(createCalendarEvent).mockImplementationOnce(async (_input, booking) => {
      await booking!.beforeInsert();
      throw new Error('Lost Calendar response');
    });
    const result = await confirmChatBooking(local);
    expect(result?.event).toBeUndefined();
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    await runBookingOperation(result!.operationId);
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
    expect(findCalendarBookingEvent).toHaveBeenCalledTimes(2);
  });

  it('finishes dashboard follow-ups by stage writes without invoking the recovery sweep', async () => {
    await meeting('meeting-1', 'A');
    vi.mocked(getRupertChatSpace).mockResolvedValue('spaces/fixture');
    const booking = await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime);
    const path = `bookingOperations/${booking.operationId}`;
    expect(store.read(path)?.stage).toBe('projection');
    expect(createZoomMeeting).not.toHaveBeenCalled();
    for (const stage of ['projection', 'zoom', 'location', 'draft', 'draft-record', 'notice']) {
      const image = store.read(path);
      expect(image).toMatchObject({ stage, followUpWake: expect.any(String) });
      await Promise.all([advanceBookingAfterWrite(booking.operationId, image), advanceBookingAfterWrite(booking.operationId, image)]);
    }
    expect(store.read(path)).toMatchObject({ stage: 'done', followUpWake: null });
    expect(createCalendarEvent).toHaveBeenCalledOnce();
    expect(createZoomMeeting).toHaveBeenCalledOnce();
    expect(createEmailDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ forceDraft: true }));
    expect(saveDraftRecord).toHaveBeenCalledOnce();
    expect(sendProactiveChatMessage).toHaveBeenCalledOnce();
    expect(releaseHoldsByMeeting).toHaveBeenCalledExactlyOnceWith('meeting-1');
  });

  it('continues from an approved Swarm Zoom location to the Exchange confirmation', async () => {
    const id = bookingId('swarm', 'with-zoom');
    await approveBooking(id, 'approval', {
      source: 'swarm', calendar, zoom: 'personal', personalZoomUrl: 'https://zoom.us/j/123',
      swarm: { requestId: 'with-zoom', attendeeEmail: 'a@example.com' },
    }, async () => {});
    post.mockResolvedValueOnce(Response.json({ status: 'accepted' }));
    const path = `bookingOperations/${id}`;
    await runBookingOperation(id, true);
    for (const stage of ['projection', 'zoom', 'location', 'exchange']) {
      const image = store.read(path);
      expect(image?.stage).toBe(stage);
      await advanceBookingAfterWrite(id, image);
    }
    expect(updateCalendarEventLocation).toHaveBeenCalledExactlyOnceWith(id, 'https://zoom.us/j/123', true);
    expect(JSON.parse(post.mock.calls[0][1].body).type).toBe('BOOKING_CONFIRMED');
    expect(store.read(path)?.stage).toBe('done');
  });

  it('leaves a delayed retry for the scheduled worker, even after an old write arrives late', async () => {
    const id = bookingId('swarm', 'deferred-write');
    await approveBooking(id, 'approval', { source: 'swarm', calendar, zoom: 'none', swarm: { requestId: 'deferred-write', attendeeEmail: 'a@example.com' } }, async () => {});
    post.mockResolvedValueOnce(Response.json({ status: 'pending' }));
    const path = `bookingOperations/${id}`;
    const calendarWrite = store.read(path);
    await advanceBookingAfterWrite(id, { ...calendarWrite, followUpWake: 'stale' });
    expect(createCalendarEvent).not.toHaveBeenCalled();
    await runBookingOperation(id, true);
    await advanceBookingAfterWrite(id, store.read(path));
    const exchange = store.read(path);
    await advanceBookingAfterWrite(id, exchange);
    expect(store.read(path)).toMatchObject({ stage: 'exchange', followUpWake: null });
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    await advanceBookingAfterWrite(id, store.read(path));
    await advanceBookingAfterWrite(id, exchange);
    expect(post).toHaveBeenCalledOnce();
    expect(store.read(path)?.stage).toBe('exchange');
  });

  it('retains distinct Zoom links and Gmail drafts across independent scheduled recoveries', async () => {
    await meeting('meeting-1', 'A');
    await meeting('meeting-2', 'B');
    const [a, b] = await Promise.all([
      approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime),
      approveDashboardBooking('meeting-2', 1, calendar.startTime, calendar.endTime),
    ]);
    expect([a, b].every(r => r.event && r.followUpPending)).toBe(true);
    expect(createZoomMeeting).not.toHaveBeenCalled();
    await recoverBookingOperations();
    await recoverBookingOperations();
    expect(createCalendarEvent).toHaveBeenCalledTimes(2);
    for (const [result, name, zoom] of [[a, 'A', '111'], [b, 'B', '222']] as const) {
      const email = `${name.toLowerCase()}@example.com`;
      const link = `https://zoom.us/j/${zoom}`;
      expect(updateCalendarEventLocation).toHaveBeenCalledWith(result.operationId, link, true);
      expect(createEmailDraft).toHaveBeenCalledWith(expect.objectContaining({ toEmail: email, meetingZoomUrl: link, meetingStart: result.event!.start, forceDraft: true }));
      expect(saveDraftRecord).toHaveBeenCalledWith(expect.objectContaining({ draftId: email }), `booking-${result.operationId}`);
    }
    expect(updatePendingMeetingStatus).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['confirms the work with the meeting while the work has no reply', false, { hasTicket: true, workHandledSeparately: false }],
    ['leaves the work out once it has its own reply', true, { hasTicket: false, workHandledSeparately: true }],
  ])('%s', async (_name, replied, told) => {
    vi.mocked(ticketReplyInThread).mockResolvedValue(replied);
    const request = await meeting('meeting-1', 'A');
    store.seed('pendingMeetings/meeting-1', { ...request, ticketTaskUrl: 'https://tickets.example.test/1' });
    const { operationId } = await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime);
    await drain(operationId);
    expect(createEmailDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(told));
  });

  it('can retry a known Gmail rejection, but parks an uncertain draft without creating another', async () => {
    await meeting('meeting-1', 'A');
    const result = await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime);
    const id = result.operationId;
    await drain(id, 3);
    vi.mocked(createEmailDraft)
      .mockImplementationOnce(async input => { await input.beforeDelivery?.(); throw new GmailDraftRejected(new Error('Known rejection')); })
      .mockImplementationOnce(async input => { await input.beforeDelivery?.(); throw new Error('Lost Gmail response'); });
    await runBookingOperation(id);
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    reportAttempt(await runBookingOperation(id));
    store.failures.reviewAlertWrite = true;
    vi.mocked(Date.now).mockReturnValue(now + 120_000);
    await runBookingOperation(id);
    expect(store.read(`alerts/booking-recovery-${id}`)).toBeUndefined();
    vi.mocked(Date.now).mockReturnValue(now + 180_000);
    await runBookingOperation(id);
    expect(store.read(`alerts/booking-recovery-${id}`)).toMatchObject({
      type: 'booking_recovery', operationId: id, failureStage: 'draft', resolved: false,
    });
    expect(createEmailDraft).toHaveBeenCalledTimes(2);
    expect(saveDraftRecord).not.toHaveBeenCalled();
  });

  it('retries Exchange result delivery under the same key without another Calendar insert', async () => {
    const id = bookingId('swarm', 'request-a');
    await approveBooking(id, 'approval', { source: 'swarm', calendar, zoom: 'none', swarm: { requestId: 'request-a', attendeeEmail: 'a@example.com' } }, async () => {});
    post.mockResolvedValueOnce(Response.json({ status: 'dead' })).mockResolvedValueOnce(Response.json({ status: 'accepted' }));
    await drain(id, 3);
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    await runBookingOperation(id);
    expect((await runBookingOperation(id)).followUpPending).toBe(false);
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(2);
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual(JSON.parse(post.mock.calls[1][1].body));
  });

  it('waits through overlapping Exchange and Life leases without exhausting the callback budget', async () => {
    const id = bookingId('swarm', 'leased-request');
    await approveBooking(id, 'approval', { source: 'swarm', calendar, zoom: 'none', swarm: { requestId: 'leased-request', attendeeEmail: 'a@example.com' } }, async () => {});
    post.mockImplementation(async () => Response.json({ status: 'pending' }));
    await drain(id, 3);
    for (let minute = 1; minute <= 12; minute++) {
      vi.mocked(Date.now).mockReturnValue(now + minute * 60_000);
      expect((await runBookingOperation(id)).needsReview).toBe(false);
    }
    expect(store.read(`bookingOperations/${id}`)?.failures).toBe(0);
    vi.mocked(Date.now).mockReturnValue(now + 13 * 60_000);
    post.mockResolvedValueOnce(Response.json({ status: 'accepted' }));
    expect((await runBookingOperation(id)).followUpPending).toBe(false);
    expect(createCalendarEvent).toHaveBeenCalledOnce();
  });

  it('releases only a definite non-effect and requires fresh approval', async () => {
    const doc = await meeting('meeting-1', 'A');
    const turn = await beginBookingTurn(local);
    const previewId = await saveChatBookingPreview(turn, { ...details, meeting: bookingMeetingDetails('meeting-1', doc) }, doc);
    const id = bookingId('pending-meeting', 'meeting-1');
    const path = `bookingOperations/${id}`;
    vi.mocked(findCalendarBookingEvent).mockRejectedValueOnce(new Error('definite pre-insert failure'));
    await confirmChatBooking(local, previewId);
    const op = store.read(path)!;
    store.seed(path, { ...op, stage: 'review', failureStage: 'calendar', attempted: true });
    await expect(resolveBookingReview(id, 'release')).rejects.toThrow('uncertain Calendar');
    store.seed(path, { ...op, stage: 'review', failureStage: 'calendar', attempted: false });
    await resolveBookingReview(id, 'release');
    await expect(confirmChatBooking(local, previewId)).resolves.toBeNull();
    const fresh = await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime);
    expect(fresh.event?.id).toBe(id);
    expect(createCalendarEvent).toHaveBeenCalledOnce();
  });

  it('cannot retry an in-flight draft after an interrupted worker parks it for review', async () => {
    await meeting('meeting-1', 'A');
    const { operationId: id } = await approveDashboardBooking('meeting-1', 1, calendar.startTime, calendar.endTime);
    await drain(id, 3);
    const path = `bookingOperations/${id}`;
    store.seed(path, { ...store.read(path), attempted: true });
    expect((await runBookingOperation(id)).needsReview).toBe(true);
    await expect(resolveBookingReview(id, 'retry')).rejects.toThrow('Gmail result is uncertain');
    expect(createEmailDraft).not.toHaveBeenCalled();
  });
});

function reportAttempt(progress: { needsReview: boolean; followUpPending: boolean }) {
  expect(progress.needsReview).toBe(true);
  expect(progress.followUpPending).toBe(false);
}
