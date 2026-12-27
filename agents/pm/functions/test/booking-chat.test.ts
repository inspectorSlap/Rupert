import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeLens, lensDeps, text, toolCall } from './helpers/fake-lens';

const lens = vi.hoisted(() => ({ deps: null as any }));
const store = await vi.hoisted(async () => (await import('./helpers/booking-transaction-fixture')).bookingTransactionFixture());
vi.mock('../src/platform/lens-call', async original => {
  const actual = await original<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surface: string, request: any) => actual.lensCall(surface, request, lens.deps) };
});
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ db: store.db, admin: { firestore: { Timestamp: { fromDate: (date: Date) => date } } } }));
vi.mock('../src/calendar/reader', async original => ({
  ...await original<object>(), getUpcomingEvents: vi.fn(async () => []),
  findCalendarBookingEvent: vi.fn(async () => null), createCalendarEvent: vi.fn(),
}));
vi.mock('../src/firestore/db', () => ({
  mapDocs: () => [],
  getPendingMeetings: vi.fn(async () => []), getHeldMeetings: vi.fn(async () => []), getPendingMeetingById: vi.fn(async () => null),
  updatePendingMeetingStatus: vi.fn(),
  getChatHistory: vi.fn(async () => []), appendChatHistory: vi.fn(async () => undefined),
}));
vi.mock('../src/gchat/proactive', () => ({
  saveRupertChatSpace: vi.fn(), getRupertChatSpace: vi.fn(async () => null), sendProactiveChatMessage: vi.fn(),
}));
vi.mock('../src/gmail/drafts', () => ({ createEmailDraft: vi.fn() }));
vi.mock('../src/firestore/config', async original => ({
  ...await original<object>(),
  getConfig: async () => ({
    classificationsLimit: 10, alertsLimit: 10, tasksLimit: 10, claudeMaxChatTurns: 3, calendarDaysContext: 7, chatModel: 'claude-sonnet-5',
  }),
}));

import { answerQuestion, handleChatEvent, GCHAT_TOOLS } from '../src/gchat/bot';
import { createCalendarEvent, getUpcomingEvents } from '../src/calendar/reader';
import { getPendingMeetingById, updatePendingMeetingStatus } from '../src/firestore/db';
import { createEmailDraft } from '../src/gmail/drafts';

const meeting = {
  title: 'Fixture review', startTime: '2026-11-20T10:00:00', endTime: '2026-11-20T10:30:00',
  timeZone: 'America/New_York', attendees: ['fixture@example.com'],
};
let fake: FakeLens;
const ask = (message: string, conversation = 'fixture-chat', actor = 'fixture-operator') =>
  answerQuestion(message, [], 'dashboard', conversation, actor);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', 'fixture-token');
  store.reset();
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
  vi.mocked(createCalendarEvent).mockImplementation(async (event, booking) => {
    await booking!.beforeInsert();
    return { id: booking!.id, title: event.title, start: event.startTime, end: event.endTime, htmlLink: 'https://calendar.example.test/fixture' };
  });
});
afterEach(() => vi.unstubAllEnvs());

const use = (toolName: string, input: unknown, id: string) => ({ kind: 'tool_use', toolUseId: id, toolName, input });

it.each([['', false], ['https://exchange.example.test', true]])('chat offers Python only with the address packaging sets (%s)', async (url, offered) => {
  vi.stubEnv('PM_PYTHON_EXCHANGE_URL', url);
  fake.reply(text('Hello.'));
  await ask('hi');
  expect(JSON.stringify(fake.requests[0]).includes('request_life_python')).toBe(offered);
});

it.each([false, true])('preview and create in one lens reply cannot insert an event (preview first: %s)', async previewFirst => {
  const preview = use('preview_calendar_event', meeting, 'preview');
  const create = use('create_calendar_event', meeting, 'create');
  fake.reply({ content: previewFirst ? [preview, create] : [create, preview], stopReason: 'tool_use' });
  expect((await ask('Create an event tomorrow at 10am')).text).toContain('Ready to create');
  expect(createCalendarEvent).not.toHaveBeenCalled();

  fake.reply(text('No pending booking.'));
  await ask('ok', 'another-chat');
  expect(createCalendarEvent).not.toHaveBeenCalled();

  const callsBeforeApproval = fake.requests.length;
  expect((await ask('ok')).text).toContain('Created: "Fixture review"');
  expect(fake.requests).toHaveLength(callsBeforeApproval);
  expect(createCalendarEvent).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ startTime: expect.stringMatching(/^2026-11-20T(10:00:00-05:00|15:00:00.000Z)$/) }),
    expect.objectContaining({ id: expect.any(String) }),
  );
});

it('a two-week search in chat never offers a time that is taken in the second week', async () => {
  const day = 86_400_000;
  vi.mocked(getUpcomingEvents).mockImplementation(async (days = 7) => Array.from({ length: days }, (_, i) => ({
    id: `busy-${i}`, title: 'Busy', attendees: [], isAllDay: false, calendarName: 'Work', isPrimary: true,
    start: new Date(Date.now() + i * day).toISOString(), end: new Date(Date.now() + (i + 1) * day).toISOString(),
  })));
  fake.reply(toolCall('find_available_slots', { durationMinutes: 30, days: 14 }), text('Nothing is open.'));
  await ask('When am I free in the next two weeks?');
  vi.mocked(getUpcomingEvents).mockImplementation(async () => []);
  const sent = JSON.stringify(fake.requests.at(-1));
  expect(sent).toContain('No available slots found');
  expect(sent).not.toContain('conflict-free, all calendars checked');
});

it('rejects standalone calendar creation and cannot turn denied tools into booking or draft truth', async () => {
  fake.reply({
    content: [
      use('create_calendar_event', meeting, 'create'),
      use('update_meeting_status', { meetingId: 'meeting-1', status: 'booked' }, 'status'),
      use('create_meeting_reply_draft', { meetingId: 'meeting-1', confirmedStart: 'invented' }, 'draft'),
    ],
    stopReason: 'tool_use',
  }, text('The event was booked and the draft was sent.'));
  expect((await ask('Create an event tomorrow at 10am')).text).toContain('No calendar booking or confirmation draft');
  expect(createCalendarEvent).not.toHaveBeenCalled();
  expect(updatePendingMeetingStatus).not.toHaveBeenCalled();
  expect(createEmailDraft).not.toHaveBeenCalled();
});

it('looks up and rejects an explicit stale meeting ID with no active meetings or attendees', async () => {
  fake.reply(toolCall('preview_calendar_event', { ...meeting, attendees: [], pendingMeetingId: 'missing-meeting' }), text('This meeting is no longer active.'));
  expect((await ask('Book the meeting')).text).toContain('no longer active');
  expect(getPendingMeetingById).toHaveBeenCalledExactlyOnceWith('missing-meeting');
  expect(createCalendarEvent).not.toHaveBeenCalled();
  expect(JSON.stringify(fake.requests[1])).toContain('The pending meeting is no longer active');
});

it('directs slot selection into the available booking preview tool', () => {
  const slotFinder = GCHAT_TOOLS.find(tool => tool.name === 'find_available_slots');
  expect(slotFinder?.description).toContain('preview_calendar_event');
  expect(slotFinder?.description).not.toContain('create_calendar_event');
});

it('books a Google Chat DM preview when the yes arrives as its own thread', async () => {
  const say = (text: string, thread: string) => handleChatEvent({
    format: 'addon', type: 'MESSAGE', spaceName: 'spaces/fixture', userName: 'users/fixture', text,
    threadName: `spaces/fixture/threads/${thread}`,
  } as any);
  fake.reply({ content: [use('preview_calendar_event', meeting, 'preview')], stopReason: 'tool_use' });
  expect(JSON.stringify(await say('Create an event tomorrow at 10am', 'one'))).toContain('Ready to create');
  expect(JSON.stringify(await say('yes', 'two'))).toContain('Created: \\"Fixture review\\"');
  expect(createCalendarEvent).toHaveBeenCalledOnce();
});

it('answers a yes to a dead preview itself and never lets the model claim a booking', async () => {
  const history = [{ role: 'assistant' as const, content: '📋 Ready to create:\n• **Fixture review**\nReply **yes**' }];
  const { text: reply } = await answerQuestion('yes', history, 'dashboard', 'fixture-chat', 'fixture-operator');
  expect(reply).toContain('no calendar event was created');
  expect(fake.requests).toHaveLength(0);
  expect(createCalendarEvent).not.toHaveBeenCalled();
});

it('turns a preview the model wrote as prose into a saved preview', async () => {
  fake.reply(text('📋 Ready to create:\n• **Fixture review**\nReply **yes** or **confirm booking** to proceed.'));
  fake.reply({ content: [use('preview_calendar_event', meeting, 'preview')], stopReason: 'tool_use' });
  expect((await ask('set a meeting tomorrow at 10am')).text).toMatch(/confirm booking [a-f0-9-]{36}/);
  expect(fake.requests[1].toolChoice ?? fake.requests[1].tool_choice).toEqual({ type: 'tool', name: 'preview_calendar_event' });
  expect((await ask('yes')).text).toContain('Created: "Fixture review"');
});

it('reports no booking when the model keeps writing previews as prose', async () => {
  fake.reply(text('📋 Ready to create:\n• **Fixture review**'));
  fake.reply(text('📋 Ready to create:\n• **Fixture review**'));
  expect((await ask('set a meeting tomorrow at 10am')).text).toContain('No calendar booking');
});
