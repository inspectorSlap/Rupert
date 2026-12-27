import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = await vi.hoisted(async () => (await import('./helpers/booking-transaction-fixture')).bookingTransactionFixture());
const fake = vi.hoisted(() => ({
  events: new Map<string, any>(), insert: vi.fn(), get: vi.fn(), patch: vi.fn(), calendar: vi.fn(),
  draft: vi.fn(), notice: vi.fn(), model: vi.fn(),
}));
vi.mock('../src/firestore/admin', () => ({ db: store.db, admin: { firestore: { Timestamp: { now: () => 123 } } } }));
vi.mock('../src/gmail/auth', () => ({ getCalendarApi: () => ({ events: fake, calendars: { get: fake.calendar } }) }));
vi.mock('../src/gchat/proactive', () => ({ getRupertChatSpace: vi.fn(async () => 'spaces/fixture'), sendProactiveChatMessage: fake.notice }));
vi.mock('../src/firestore/db', () => ({
  createCalendarBooking: vi.fn(), saveDraftRecord: vi.fn(async () => 'draft'), updateCalendarBookingZoom: vi.fn(), updatePendingMeetingStatus: vi.fn(),
}));
vi.mock('../src/gmail/drafts', () => ({
  createEmailDraft: fake.draft, draftDeliveryFields: () => ({}), GmailDraftRejected: class extends Error {},
}));
vi.mock('../src/gmail/reader', () => ({ fetchEmailByMessageId: vi.fn(async () => null) }));
vi.mock('../src/skills/pangram-check', () => ({ scoreDraftAsync: vi.fn() }));
vi.mock('../src/personas/extractor', () => ({ extractPersona: vi.fn() }));
vi.mock('../src/platform/swarm-llm', () => ({ swarmLLM: fake.model, anthropicModelToCanonical: (model: string) => model }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));

const example = () => JSON.parse(readFileSync(join(__dirname, '..', 'pm-profile.example.json'), 'utf8'));
const start = '2026-11-19T16:00:00Z', end = '2026-11-19T16:30:00Z';
const link = 'https://meet.google.com/abc-defg-hij';
const now = Date.parse('2026-11-19T15:00:00Z');
const ready = (uri = link) => ({
  createRequest: { status: { statusCode: 'success' } }, conferenceSolution: { key: { type: 'hangoutsMeet' } },
  entryPoints: [{ entryPointType: 'phone', uri: 'tel:+1-555-0100' }, { entryPointType: 'video', uri }],
});
const unfinished = (statusCode: string) => ({ createRequest: { status: { statusCode } } });
let directory: string;

function install(meetings: unknown): void {
  const file = join(directory, 'profile.json');
  writeFileSync(file, JSON.stringify({ ...example(), meetings }));
  vi.stubEnv('RUPERT_PM_PROFILE', file);
  vi.resetModules();
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pm-meeting-'));
  vi.clearAllMocks();
  store.reset();
  fake.events.clear();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network'); }));
  fake.get.mockImplementation(async ({ eventId }) => {
    if (!fake.events.has(eventId)) throw { response: { status: 404 } };
    return { data: structuredClone(fake.events.get(eventId)) };
  });
  fake.insert.mockImplementation(async ({ requestBody }) => {
    fake.events.set(requestBody.id, { ...requestBody, status: 'confirmed', htmlLink: 'https://calendar.example.test/event' });
    return { data: fake.events.get(requestBody.id) };
  });
  fake.patch.mockImplementation(async ({ eventId, conferenceDataVersion, requestBody }) => {
    const { conferenceData, ...changes } = requestBody;
    Object.assign(fake.events.get(eventId), changes, conferenceDataVersion === 1 && conferenceData ? { conferenceData: ready() } : {});
    return { data: structuredClone(fake.events.get(eventId)) };
  });
  fake.draft.mockImplementation(async input => {
    await input.beforeDelivery?.();
    return { draftId: 'd', draftUrl: '', body: 'Confirmed', subject: input.subject, toEmail: input.toEmail, delivery: 'draft', autoSent: false };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

async function approve() {
  store.seed('pendingMeetings/m1', {
    status: 'pending', fromEmail: 'maya@harbor.example', fromName: 'Maya', subject: 'Review', messageId: 'message', threadId: 'thread',
    createdAt: { toMillis: () => now }, proposedSlots: [{ start, end, label: 'Available' }], durationMinutes: 30, dateConstraints: '', notes: '',
  });
  const { approveDashboardBooking } = await import('../src/calendar/booking-consent');
  const operations = await import('../src/calendar/booking-operations');
  const { operationId: id } = await approveDashboardBooking('m1', 1, start, end);
  const path = `bookingOperations/${id}`;
  return {
    id, ...operations, read: () => store.read(path)!, change: (patch: object) => store.seed(path, { ...store.read(path), ...patch }),
    until: async (stage: string) => { for (let i = 0; i < 9 && store.read(path)!.stage !== stage; i++) await operations.runBookingOperation(id); },
  };
}
const meetRequests = () => fake.patch.mock.calls.map(([call]) => call).filter(call => call.requestBody.conferenceData);

describe('choosing a meeting service', () => {
  it.each(['teams', 'Zoom', '', null])('refuses %j at startup and names the choices', async provider => {
    install({ provider });
    await expect(import('../src/profile/settings')).rejects.toThrow(`"${provider}", which PM does not support yet. Use zoom or google-meet`);
  });

  it('refuses a missing choice and an unsupported older service', async () => {
    install({});
    await expect(import('../src/profile/settings')).rejects.toThrow('PM profile is missing: meetings.provider');
    install({ provider: 'google-meet', finishing: ['teams'] });
    await expect(import('../src/profile/settings')).rejects.toThrow('"teams"');
  });

  it.each([
    [{ provider: 'zoom' }, 3], [{ provider: 'google-meet' }, 0], [{ provider: 'google-meet', finishing: ['zoom'] }, 3],
  ])('%j needs %i meeting credentials', async (meetings, count) => {
    install(meetings);
    const { meetingSecrets } = await import('../src/conference/services');
    expect(meetingSecrets).toHaveLength(count);
  });

  it('a Zoom installation stores no service name, so its records keep their shape', async () => {
    install({ provider: 'zoom' });
    const booking = await approve();
    expect(booking.read()).toMatchObject({ zoom: 'meeting' });
    expect(booking.read()).not.toHaveProperty('meetingService');
  });
});

describe('a booking with Google Meet', () => {
  beforeEach(() => install({ provider: 'google-meet' }));

  it('puts the link on the event, tells the guest once, and names Google Meet in the draft and the notice', async () => {
    const booking = await approve();
    expect(booking.read()).toMatchObject({ zoom: 'meeting', meetingService: 'google-meet' });
    await booking.until('done');
    expect(meetRequests()).toHaveLength(1);
    expect(meetRequests()[0]).toMatchObject({
      calendarId: 'primary', eventId: booking.id, conferenceDataVersion: 1, sendUpdates: 'none',
      requestBody: { conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } } },
    });
    expect(fake.events.get(booking.id).location).toBe(link);
    expect(fake.patch.mock.calls.filter(([call]) => call.sendUpdates === 'all')).toHaveLength(1);
    expect(fake.draft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ meetingZoomUrl: link, meetingLabel: 'Google Meet' }));
    expect(fake.notice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`\nGoogle Meet: ${link}`), expect.anything());
    expect(booking.read()).toMatchObject({ stage: 'done', zoomUrl: link });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('waits for a link Google is still creating without asking for a second one', async () => {
    const booking = await approve();
    await booking.until('zoom');
    fake.patch.mockImplementationOnce(async ({ eventId }) => {
      fake.events.get(eventId).conferenceData = unfinished('pending');
      return { data: structuredClone(fake.events.get(eventId)) };
    });
    await booking.runBookingOperation(booking.id);
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    await booking.runBookingOperation(booking.id);
    expect(booking.read()).toMatchObject({ stage: 'zoom', failures: 2 });
    fake.events.get(booking.id).conferenceData = ready();
    vi.mocked(Date.now).mockReturnValue(now + 120_000);
    await booking.runBookingOperation(booking.id);
    expect(booking.read()).toMatchObject({ stage: 'location', zoomUrl: link });
    expect(meetRequests()).toHaveLength(1);
  });

  it('finds the link after a lost answer, and asks again under a new request id after a refusal', async () => {
    const booking = await approve();
    await booking.until('zoom');
    fake.patch.mockImplementationOnce(async ({ eventId }) => {
      fake.events.get(eventId).conferenceData = unfinished('failure');
      throw new Error('Lost answer');
    });
    await booking.runBookingOperation(booking.id);
    expect(booking.read()).toMatchObject({ stage: 'zoom', attempted: false });
    vi.mocked(Date.now).mockReturnValue(now + 60_000);
    fake.patch.mockImplementationOnce(async ({ eventId }) => {
      fake.events.get(eventId).conferenceData = ready();
      throw new Error('Lost answer');
    });
    await booking.runBookingOperation(booking.id);
    vi.mocked(Date.now).mockReturnValue(now + 120_000);
    await booking.runBookingOperation(booking.id);
    expect(booking.read()).toMatchObject({ stage: 'location', zoomUrl: link });
    const ids = meetRequests().map(call => call.requestBody.conferenceData.createRequest.requestId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('asks for review when no link ever arrives, and the operator can try again', async () => {
    const booking = await approve();
    await booking.until('zoom');
    fake.patch.mockRejectedValue(new Error('Google Meet unavailable'));
    for (let minute = 0; minute < 10; minute++) {
      vi.mocked(Date.now).mockReturnValue(now + minute * 60_000);
      await booking.runBookingOperation(booking.id);
    }
    expect(booking.read()).toMatchObject({ stage: 'review', failureStage: 'zoom', attempted: false });
    expect(store.read(`alerts/booking-recovery-${booking.id}`)?.reasoning).toMatch(/^The meeting link stage needs review/);
    await booking.resolveBookingReview(booking.id, 'retry');
    expect(booking.read()).toMatchObject({ stage: 'zoom', failures: 0 });
  });

  it('leaves an event that is not its own booking alone', async () => {
    const booking = await approve();
    await booking.until('zoom');
    fake.events.get(booking.id).extendedProperties = {};
    await booking.runBookingOperation(booking.id);
    expect(meetRequests()).toHaveLength(0);
    expect(booking.read().stage).toBe('zoom');
  });
});

it('a Zoom booking saved before a switch to Google Meet still finishes with Zoom', async () => {
  install({ provider: 'google-meet', finishing: ['zoom'] });
  for (const name of ['ACCOUNT_ID', 'CLIENT_ID', 'CLIENT_SECRET']) vi.stubEnv(`ZOOM_${name}`, 'fixture');
  vi.mocked(fetch).mockImplementation(async url => Response.json(String(url).includes('/oauth/')
    ? { access_token: 'token', expires_in: 3600 } : { id: 1, join_url: 'https://zoom.us/j/1' }));
  const booking = await approve();
  const { meetingService: _service, ...saved } = booking.read();
  store.seed(`bookingOperations/${booking.id}`, saved);
  await booking.until('done');
  expect(meetRequests()).toHaveLength(0);
  expect(fake.draft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ meetingZoomUrl: 'https://zoom.us/j/1', meetingLabel: 'Zoom' }));
  expect(fake.notice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('\nZoom: https://zoom.us/j/1'), expect.anything());
});

describe('the health check', () => {
  it.each([
    [['hangoutsMeet'], 'green'], [['addOn'], 'yellow'], [undefined, 'yellow'],
  ])('reads whether the calendar allows Google Meet: %j', async (allowed, status) => {
    install({ provider: 'google-meet' });
    fake.calendar.mockResolvedValue({ data: { conferenceProperties: { allowedConferenceSolutionTypes: allowed } } });
    const { checkMeetingService } = await import('../src/platform/health');
    expect(await checkMeetingService()).toMatchObject({ id: 'google_meet', status });
    expect(fake.patch).not.toHaveBeenCalled();
  });
});

it.each([
  ['zoom', 'share a Zoom meeting link, use zoom_link', 'send a zoom'],
  ['google-meet', 'share a Google Meet link, use zoom_link', 'send a meet link'],
])('the text-message classifier asks about %s', async (provider, rule, sample) => {
  install({ provider });
  fake.model.mockResolvedValue({ content: [{ type: 'text', text: '{"list":"zoom_link"}' }] });
  vi.doMock('../src/firestore/config', () => ({ getConfig: async () => ({ classificationModel: 'm' }) }));
  const { classifySms } = await import('../src/sms/classifier');
  await classifySms('Sam', ['link?']);
  const { system } = fake.model.mock.calls[0][0];
  expect(system).toContain(rule);
  expect(system).toContain(sample);
  vi.doUnmock('../src/firestore/config');
});
