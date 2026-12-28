// Chat exchanges PM once answered badly, with invented names. The real chat code,
// history, booking consent and lens client run on an in-memory Firestore; only the model, Google and Gmail are faked.
import { getGmailApi } from '../src/gmail/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lens = vi.hoisted(() => ({ deps: null as any }));
const fs = vi.hoisted(() => ({ current: null as any }));
const google = vi.hoisted(() => ({ post: vi.fn(), contacts: vi.fn(), other: vi.fn() }));
vi.mock('../src/platform/lens-call', async original => {
  const actual = await original<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surface: string, request: any) => actual.lensCall(surface, request, lens.deps) };
});
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));
vi.mock('googleapis', () => ({ google: {
  auth: { GoogleAuth: class {}, OAuth2: class { setCredentials() {} } },
  chat: () => ({ spaces: { messages: { create: google.post } } }),
  people: () => ({ people: { searchContacts: google.contacts }, otherContacts: { search: google.other } }),
} }));
vi.mock('../src/gmail/auth', () => ({ getGmailClient: () => ({}), getGmailApi: vi.fn(), getCalendarApi: vi.fn() }));
vi.mock('../src/calendar/reader', async original => ({
  ...await original<object>(), getUpcomingEvents: vi.fn(async () => []),
  findCalendarBookingEvent: vi.fn(async () => null), createCalendarEvent: vi.fn(),
}));
vi.mock('../src/calendar/holds', () => ({
  placeHolds: vi.fn(async ({ slots }: any) => slots.map((s: any, i: number) => ({ eventId: `hold-${i}`, slotKey: s.start, label: s.label }))),
  releaseHoldsByMeeting: vi.fn(async () => 1), releaseAllHolds: vi.fn(async () => 1), releaseHoldsToday: vi.fn(async () => 1),
}));
vi.mock('../src/calendar/scheduling-lessons', () => ({ writeSchedulingLesson: vi.fn(async () => undefined) }));
vi.mock('../src/gmail/drafts', () => ({
  createEmailDraft: vi.fn(), createOutboundMeetingRescheduleDraft: vi.fn(), draftDeliveryFields: vi.fn(),
  createOfferTimesDraft: vi.fn(async () => ({ subject: 'Re: Launch', draftId: 'd1', draftUrl: 'https://mail.example.test/d1', body: 'Hi' })),
}));
vi.mock('../src/firestore/config', async original => ({
  ...await original<object>(),
  getConfig: async () => ({
    classificationsLimit: 10, alertsLimit: 10, tasksLimit: 10, claudeMaxChatTurns: 4, calendarDaysContext: 7, chatHistoryLimit: 20,
    chatModel: 'claude-sonnet-5', meetingChecksEnabled: true, meetingCheckDelaysMinutes: [20],
  }),
}));

import { FakeLens, lensDeps, text, toolCall } from './helpers/fake-lens';
import { fakeFirestore } from './helpers/fake-firestore';
import { GCHAT_TOOLS, handleChatEvent } from '../src/gchat/bot';
import { purgeStaleProposalsFromChatHistory, sendProactiveChatMessage } from '../src/gchat/proactive';
import { createCalendarEvent } from '../src/calendar/reader';
import { placeHolds } from '../src/calendar/holds';
import { createOfferTimesDraft, createOutboundMeetingRescheduleDraft } from '../src/gmail/drafts';
import { CHAT_DRAFTS, runChatDraft } from '../src/gchat/draft-worker';
import { runMeetingCheck } from '../src/meetings/check';
import { MEETING_CHECKS } from '../src/meetings/calendar-watch';

const SPACE = 'spaces/fixture', HISTORY = 'spaces_fixture';
const HOUR = 3_600_000;
let fake: FakeLens;
let threads = 0;

/** One Google Chat message. In a direct message every one is its own thread. */
const say = async (message: string): Promise<string> => {
  const reply: any = await handleChatEvent({
    format: 'addon', type: 'MESSAGE', spaceName: SPACE, userName: 'users/1', text: message, threadName: `${SPACE}/threads/${++threads}`,
  } as any);
  await vi.waitFor(() => expect(history().at(-1)?.role).toBe('assistant'));
  await new Promise(done => setTimeout(done, 5));
  return reply.hostAppDataAction.chatDataAction.createMessageAction.message.text;
};
const history = (): any[] => fs.current.doc('chatHistory', HISTORY)?.messages ?? [];
const post = (message: string, asTurn = false) => sendProactiveChatMessage(message, { recordInHistory: asTurn });
/** What the model was sent on its latest call: the conversation, and the standing context. */
const sentMessages = (): string => JSON.stringify(fake.requests.at(-1).messages);
const sentAll = (): string => JSON.stringify(fake.requests.at(-1));
const operations = (): any[] => fs.current.ids('bookingOperations').map((id: string) => fs.current.doc('bookingOperations', id));

const at = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
const slot = (label: string, hours: number) => ({
  start: new Date(Date.now() + hours * HOUR).toISOString(), end: new Date(Date.now() + (hours + 0.5) * HOUR).toISOString(), label,
});
const SLOTS = [slot('Mon, Jan 4 · 10:00–10:30 AM', 48), slot('Tue, Jan 5 · 2:00–2:30 PM', 72), slot('Wed, Jan 6 · 4:00–4:30 PM', 96)];
const request = (id: string, over: Record<string, unknown> = {}) => fs.current.seed('pendingMeetings', id, {
  messageId: `m-${id}`, threadId: `t-${id}`, fromEmail: 'dana.reyes@client.test', fromName: 'Dana Reyes', subject: 'Launch planning',
  durationMinutes: 30, dateConstraints: 'next week', notes: '', proposedSlots: SLOTS, status: 'pending', createdAt: at(Date.now() - HOUR), ...over,
});
const card = (id: string, slots = SLOTS, who = 'Dana Reyes') =>
  `📅 ${who} (guest@client.test) asked for time — "next week"\nYou're free:\n${slots.map((s, i) => `  ${i + 1}. ${s.label}`).join('\n')}\n\n` +
  `How do you want to handle it?\n • Offer times → e.g. "offer 1"\n • "skip"\nMeeting ID: ${id}`;
const event = { title: 'Dana sync', startTime: '2030-12-27T14:00:00', endTime: '2030-12-27T14:30:00', attendees: ['dana.reyes@client.test'] };

/** What Google does with each draft chat asks for, twice over. */
const deliver = async () => {
  for (const id of [...fs.current.ids(CHAT_DRAFTS), ...fs.current.ids(CHAT_DRAFTS)]) await runChatDraft(id, fs.current.doc(CHAT_DRAFTS, id));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', 'fixture-token');
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', SPACE);
  vi.stubEnv('GCHAT_SPACE_NAME', SPACE);
  fs.current = fakeFirestore();
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
  google.post.mockResolvedValue({});
  google.contacts.mockResolvedValue({ data: { results: [] } });
  google.other.mockResolvedValue({ data: { results: [] } });
  vi.mocked(createCalendarEvent).mockImplementation(async (e, booking) => {
    await booking!.beforeInsert();
    return { id: booking!.id, title: e.title, start: e.startTime, end: e.endTime, htmlLink: 'https://calendar.example.test/1' };
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('no false "booked"', () => {
  it.each(['yes', 'Yes please', 'Yes, go ahead. Thanks!'])('"%s" to a preview books it, without the model', async approval => {
    fake.reply(toolCall('preview_calendar_event', event));
    expect(await say('Book a call with dana.reyes@client.test Friday at 2pm')).toContain('Ready to create');
    expect(await say(approval)).toContain('Created: "Dana sync"');
    expect(fake.requests).toHaveLength(1);
    expect(operations()).toMatchObject([{ stage: 'projection', event: { title: 'Dana sync' } }]);
  });

  it('a yes with a change in it supersedes the preview instead of booking it', async () => {
    fake.reply(toolCall('preview_calendar_event', event), text('What time instead?'));
    await say('Book a call with dana.reyes@client.test Friday at 2pm');
    await say('Yes but later in the day');
    await say('Yes please');
    expect(createCalendarEvent).not.toHaveBeenCalled();
    expect(operations()).toHaveLength(0);
  });

  it('a "Done, booked" with no booking behind it is replaced by the model\'s true answer', async () => {
    await post('Shall I set up the call with Dana for Friday at 2pm?', true);
    fake.reply(text('Done, booked! Your call with Dana is set for Friday at 2pm.'), toolCall('preview_calendar_event', event));
    const reply = await say('Yes please');
    expect(reply).toContain('Ready to create');
    expect(reply).not.toMatch(/booked/i);
    expect(sentMessages()).toContain('That reply was not sent');
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('a model that insists is overruled with a true answer, not an error', async () => {
    fake.reply(text('Done, booked!'), text('It has been booked for Friday at 2pm.'));
    const reply = await say('Book the call with Dana');
    expect(reply).toContain('Nothing was booked, moved or cancelled');
    expect(reply).toContain('preview to approve');
    expect(fake.requests).toHaveLength(2);
  });

  it.each([['Move the Dana call to 3pm', "I've moved it to 3pm."], ['Cancel the Dana call', "Done. I've cancelled the call with Dana."]])(
    '"%s" cannot be answered as done, even with the event booked', async (question, claim) => {
      fake.reply(toolCall('preview_calendar_event', event));
      await say('Book a call with dana.reyes@client.test Friday at 2pm');
      await say('yes');
      fake.reply(text(claim), text("I can't change an existing event. You can do it in Google Calendar."));
      expect(await say(question)).toContain("can't change an existing event");
    });

  it('a real booking may be spoken of as booked', async () => {
    fake.reply(toolCall('preview_calendar_event', event));
    await say('Book a call with dana.reyes@client.test Friday at 2pm');
    await say('yes please');
    fake.reply(text("You're all set. It's booked for Friday at 2pm with Dana."));
    expect(await say('Thanks!')).toContain("It's booked for Friday at 2pm");
    fake.reply(text('Yes, I booked Dana for Friday at 2pm.'));
    expect(await say('Did you book Dana?')).toContain('Yes, I booked Dana');
    expect(fake.requests).toHaveLength(3);
  });

  it('what another tool did is still reported when a booking claim is overruled', async () => {
    fake.reply(toolCall('release_scheduling_holds', { scope: 'all' }), text("Released it, and I've booked the call."), text("I've booked the call."));
    const reply = await say('Release my holds and book the call with Dana');
    expect(reply).toContain('Released 1 hold(s)');
    expect(reply).toContain('Nothing was booked');
  });

  it('after a booking, "yes please" to a newer question is not answered with the old booking', async () => {
    fake.reply(toolCall('preview_calendar_event', event));
    await say('Book a call with dana.reyes@client.test Friday at 2pm');
    await say('yes');
    await post('📝 "Launch planning" looks like it has ClickUp work. Say "pull tickets from Launch planning".', true);
    fake.reply(text('Which list should they go to?'));
    expect(await say('Yes please')).toBe('Which list should they go to?');
    expect(createCalendarEvent).toHaveBeenCalledOnce();
  });
});

describe('PM remembers what it sent', () => {
  it('an alert about a failed check is in the next turn, with its reason', async () => {
    const endMs = Date.now() - HOUR;
    fs.current.seed(MEETING_CHECKS, 'k1', { eventId: 'e1', title: 'Launch planning', startMs: endMs - HOUR, endMs, attendees: [], status: 'scheduled' });
    await runMeetingCheck({ key: 'k1', endMs, attempt: 1 }, {
      enqueue: vi.fn(), draft: vi.fn(), triage: vi.fn(), notify: (t, o) => sendProactiveChatMessage(t, o),
      recording: async () => { throw new Error('Wispr MCP HTTP 503: upstream unavailable'); },
    } as any);
    await say('What happened with the API?');
    expect(sentMessages()).toContain('Notice you posted here');
    expect(sentMessages()).toContain('check Wispr for \\"Launch planning\\"');
    expect(sentMessages()).toContain('HTTP 503: upstream unavailable');
  });

  it('notices stay few, short and recent, and never push the conversation out', async () => {
    await say('Remember the blue folder');
    for (let i = 1; i <= 60; i++) await post(`Notice number ${i}. ${'word '.repeat(400)}`);
    expect(history().filter(m => m.notice)).toHaveLength(5);
    await say('What did I ask you to remember?');
    const sent = sentMessages();
    expect(sent).toContain('blue folder');
    expect(sent).toContain('Notice number 60.');
    expect(sent).not.toContain('Notice number 55.');
    expect(sent.length).toBeLessThan(6_000);

    fs.current.doc('chatHistory', HISTORY).messages.forEach((m: any) => { m.ts -= 25 * HOUR; });
    await say('And now?');
    expect(sentMessages()).toContain('blue folder');
    expect(sentMessages()).not.toContain('Notice number 60.');
  });

  it('a notice that did not reach the chat is not remembered', async () => {
    google.post.mockRejectedValue(new Error('chat down'));
    await post('⚠️ Something broke');
    expect(history()).toHaveLength(0);
  });

  it('a notice between a preview and its yes does not stop the booking', async () => {
    fake.reply(toolCall('preview_calendar_event', event));
    await say('Book a call with dana.reyes@client.test Friday at 2pm');
    await post('🎙️ No Wispr recording for "Launch planning".');
    expect(await say('Yes please')).toContain('Created: "Dana sync"');
  });
});

describe('slot cards stay while their slots are held or being answered', () => {
  it('"send the invite for #2" after offering slot 2 still has the card, the person and what was offered', async () => {
    request('dana');
    await post(card('dana'), true);
    fake.reply(toolCall('place_scheduling_hold', { meetingId: 'dana', slots: [2] }));
    await say('offer 2');
    await deliver();
    await vi.waitFor(() => expect(fs.current.doc('pendingMeetings', 'dana').status).toBe('held'));

    await say('Send the invite for #2');
    expect(sentMessages()).toContain('Meeting ID: dana');
    expect(sentMessages()).toContain(`#2 ${SLOTS[1].label} offered to Dana Reyes and held`);
    expect(sentAll()).toMatch(/HELD MEETING REQUESTS[^=]*===\\n- ID:dana \| From: Dana Reyes \(dana\.reyes@client\.test\)/);
  });

  it.each(['declined', 'superseded', 'booked'])('a %s request\'s card is still removed', async status => {
    request('dana', { status });
    await post(card('dana'), true);
    await say('Send the invite for #2');
    expect(sentMessages()).not.toContain('Meeting ID: dana');
  });

  it('a new request clears old conflict cards but not one still open or held', async () => {
    const conflict = (id: string) => `⚠️ Meeting Conflict — ${id}\n  1. ${SLOTS[0].label}\nReply "book [slot #]" to propose an alternative.\nMeeting ID: ${id}`;
    request('open', { status: 'conflict' }); request('kept', { status: 'held' }); request('gone', { status: 'declined' });
    for (const id of ['open', 'kept', 'gone']) await post(conflict(id), true);
    await purgeStaleProposalsFromChatHistory();
    expect(history().map(m => /Meeting ID: (\w+)/.exec(m.content)![1])).toEqual(['open', 'kept']);
  });
});

describe('contact lookup', () => {
  const person = (name: string, email: string) => ({ person: { names: [{ displayName: name }], emailAddresses: [{ value: email }] } });
  const contact = (name: string, email: string) => fs.current.seed('knownContacts', email, { id: email, name, email });

  it('someone already found is not looked up again, so there is one address and nothing to ask', async () => {
    contact('Dana Reyes', 'dana.reyes@client.test');
    google.contacts.mockResolvedValue({ data: { results: [person('Dana Reyes', 'dana.old@elsewhere.test')] } });
    fake.reply(toolCall('lookup_sender', { query: 'Dana Reyes' }), toolCall('preview_calendar_event', event));
    expect(await say('Send an invite to Dana Reyes for Friday at 2pm')).toContain('dana.reyes@client.test');
    expect(google.contacts).not.toHaveBeenCalled();
    expect(sentAll()).not.toContain('dana.old@elsewhere.test');
    expect(GCHAT_TOOLS.map(t => t.name)).not.toContain('lookup_contact');
  });

  it('Google Contacts is searched when nobody is found', async () => {
    google.contacts.mockResolvedValue({ data: { results: [person('Lee Park', 'lee.park@elsewhere.test')] } });
    fake.reply(toolCall('lookup_sender', { query: 'Lee Park' }), text('Which day?'));
    await say('Send an invite to Lee Park');
    expect(sentMessages()).toContain('Lee Park: lee.park@elsewhere.test');
  });

  it('nobody anywhere, and a search that could not run, are told apart', async () => {
    fake.reply(toolCall('lookup_sender', { query: 'Sam' }), text('What is their address?'));
    await say('Invite Sam');
    expect(sentMessages()).toContain('No contacts found');
    google.contacts.mockRejectedValue(new Error('invalid_grant'));
    fake.reply(toolCall('lookup_sender', { query: 'Sam' }), text('What is their address?'));
    await say('Invite Sam again');
    expect(sentMessages()).toContain('could not be searched');
  });
});

it('drafts a request to move a meeting from what was asked, once', async () => {
  vi.mocked(createOutboundMeetingRescheduleDraft).mockResolvedValue({ draftId: 'd2', draftUrl: 'https://mail.example.test/d2' } as any);
  fs.current.seed(CHAT_DRAFTS, 'move', { kind: 'reschedule', toEmail: 'dana.reyes@client.test', context: { meetingTitle: 'Launch planning' } });
  await deliver();
  expect(createOutboundMeetingRescheduleDraft).toHaveBeenCalledExactlyOnceWith({ toEmail: 'dana.reyes@client.test', toName: 'Dana Reyes', rescheduleContext: { meetingTitle: 'Launch planning' } });
  expect(history().at(-1)!.content).toContain('https://mail.example.test/d2');
});

describe('a bare number answers the latest list of times', () => {
  const offered = () => vi.mocked(placeHolds).mock.calls.map(([input]) => ({ id: input.meetingId, slots: input.slots.map(s => s.label) }));

  it.each(['2', '#2', '2.'])('"%s" offers slot 2 and books nothing', async message => {
    request('dana');
    await post(card('dana'), true);
    expect(await say(message)).toContain(`holding ${SLOTS[1].label}`);
    expect(placeHolds).not.toHaveBeenCalled();
    await deliver();
    expect(createOfferTimesDraft).toHaveBeenCalledOnce();
    expect(fs.current.doc('pendingMeetings', 'dana')).toMatchObject({ status: 'held', offeredSlots: [SLOTS[1].start] });
    expect(history().at(-1)!.content).toContain('Held 1 slot(s)');
    expect(offered()).toEqual([{ id: 'dana', slots: [SLOTS[1].label] }]);
    expect(fake.requests).toHaveLength(0);
    expect(createCalendarEvent).not.toHaveBeenCalled();
    expect(operations()).toHaveLength(0);
  });

  it('says so in chat when the offer cannot be finished', async () => {
    request('dana');
    await post(card('dana'), true);
    await say('2');
    vi.mocked(createOfferTimesDraft).mockRejectedValueOnce(new Error('Gmail is down'));
    await deliver();
    expect(history().at(-1)!.content).toContain('Couldn\'t finish holding those times / drafting the offer for "Launch planning"');
  });

  it('means the latest card, and a plain notice after it changes nothing', async () => {
    const later = [slot('Thu, Jan 7 · 9:00–9:30 AM', 120), slot('Fri, Jan 8 · 9:00–9:30 AM', 144)];
    request('dana'); request('lee', { fromName: 'Lee Park', proposedSlots: later });
    await post(card('dana'), true);
    await post(card('lee', later, 'Lee Park'), true);
    await post('🎙️ No Wispr recording for "Launch planning".');
    await say('2');
    await deliver();
    expect(offered()).toEqual([{ id: 'lee', slots: [later[1].label] }]);
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['no list was shown', async () => { request('dana'); }, '2'],
    ['the number is not on the list', async () => { request('dana'); await post(card('dana'), true); }, '4'],
    ['the number is zero', async () => { request('dana'); await post(card('dana'), true); }, '0'],
    ['the request was declined', async () => { request('dana', { status: 'declined' }); await post(card('dana'), true); }, '2'],
    ['the request was already answered', async () => { request('dana', { status: 'held' }); await post(card('dana'), true); }, '2'],
    ['the times were replaced since', async () => { request('dana', { proposedSlots: [...SLOTS].reverse() }); await post(card('dana'), true); }, '1'],
    ['the time has passed', async () => {
      const past = [slot('Mon, Jan 4 · 10:00–10:30 AM', -2)]; request('dana', { proposedSlots: past }); await post(card('dana', past), true);
    }, '1'],
    ['a newer list is about something else', async () => {
      request('dana'); await post(card('dana'), true); await post('⚠️ You have 2 calendar conflicts:\n\n1. Mon — "A" overlaps "B"\n2. Tue — "C" overlaps "D"');
    }, '2'],
    ['PM has since asked something else', async () => {
      request('dana'); await post(card('dana'), true); fake.reply(text('How many people will join?')); await say('Set up a separate session');
    }, '2'],
    ['there is more than a number', async () => { request('dana'); await post(card('dana'), true); }, '2 people'],
  ])('is treated normally when %s', async (_why, setUp, message) => {
    await setUp();
    const before = fake.requests.length;
    await say(message);
    expect(fake.requests.length).toBe(before + 1);
    expect(placeHolds).not.toHaveBeenCalled();
  });

  it('supersedes an unapproved preview, like any other message', async () => {
    fake.reply(toolCall('preview_calendar_event', event));
    await say('Book a call with dana.reyes@client.test Friday at 2pm');
    request('dana');
    await post(card('dana'), true);
    await say('1');
    await say('yes please');
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });
});

describe('the Attention list', () => {
  const item = (id: string, over: Record<string, unknown> = {}) => fs.current.seed('attentionFindings', id, {
    needleType: 'commitment-dropped', subject: 'Spring launch', senderEmail: 'robin@client.test', when: '2026-12-22T21:38:00Z',
    evidence: "I'll get the signed brief to Sam", status: 'open', detectedAt: at(Date.now() - 48 * HOUR), dedupKey: id, ...over,
  });

  it('he sees every open item, and what was closed lately and how', async () => {
    item('a1');
    item('a2', { subject: 'Invoice', status: 'auto-resolved', resolutionDetail: 'The invoice went out with this email.', reviewedAt: at(Date.now() - HOUR) });
    item('a3', { subject: 'Old one', status: 'dismissed', reviewedAt: at(Date.now() - 200 * HOUR) });
    fake.reply(text('One: Spring launch.'));
    await say('Is the dropped ball still open?');
    const seen = sentAll();
    for (const part of ['ID:a1 | Dropped ball', 'robin@client.test', "I'll get the signed brief to Sam", 'Tue, Dec 22, 4:38 PM', 'you cleared it', 'The invoice went out with this email.']) expect(seen).toContain(part);
    expect(seen).not.toContain('Old one');
  });

  it('he sees who wrote the flagged words, to whom, and everything the operator has sent since, and is told when it cannot be read', async () => {
    item('a1', { threadId: 't-robin' });
    const list = vi.fn(async () => ({ data: { messages: [{ id: 's1' }, { id: 's2' }] } }));
    const sent: Record<string, any> = {
      s1: { id: 's1', threadId: 't-new', internalDate: String(Date.parse('2026-12-28T13:20:00Z')), snippet: 'Here is the signed brief', payload: { headers: [{ name: 'To', value: 'sam@client.test' }, { name: 'Subject', value: 'Signed brief' }] } },
      s2: { id: 's2', threadId: 't-robin', internalDate: String(Date.parse('2026-12-23T15:00:00Z')), snippet: 'On it', payload: { headers: [{ name: 'To', value: 'robin@client.test' }, { name: 'Subject', value: 'Re: Spring launch' }] } },
    };
    const email = (from: string, to: string, at: string, body: string) => ({
      internalDate: String(Date.parse(at)), payload: { mimeType: 'text/plain', body: { data: Buffer.from(body).toString('base64url') }, headers: [{ name: 'From', value: from }, { name: 'To', value: to }] },
    });
    // The first email only repeats the words. The second is where they were written.
    const thread = async () => ({ data: { messages: [
      email('robin@client.test', 'operator@agency.test', '2026-12-22T14:00:00Z', "Any news?\n\nOn Mon, Dec 21, 2026 at 9:00 AM Someone wrote:\n> I'll get the signed brief to Sam"),
      email('operator@agency.test', 'lee@client.test', '2026-12-22T18:50:00Z', "Lee,\nI'll get the signed\nbrief to Sam"),
    ] } });
    vi.mocked(getGmailApi).mockReturnValue({ users: { messages: { list, get: async ({ id }: any) => ({ data: sent[id] }) }, threads: { get: thread } } } as any);
    fake.reply(text('It went to Sam this morning.'));
    await say('Is the dropped ball still open?');
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ labelIds: ['SENT'], q: `after:${Date.parse('2026-12-22T18:50:00Z') / 1000 + 1}` }));
    for (const part of ['written by operator@agency.test to lee@client.test, Tue, Dec 22, 1:50 PM', 'Mon, Dec 28, 8:20 AM | to sam@client.test', 'Here is the signed brief', 'in the thread of item a1']) expect(sentAll()).toContain(part);

    vi.mocked(getGmailApi).mockReturnValue({ users: { messages: { list: async () => { throw new Error('Gmail is down'); } } } } as any);
    fake.reply(text('I could not check.'));
    await say('And now?');
    expect(sentAll()).toContain('They could not be read just now');
    vi.mocked(getGmailApi).mockReset();
  });

  it('he closes one on the operator\'s word, and brings it back', async () => {
    item('a1');
    fake.reply(toolCall('update_attention_item', { itemId: 'a1', status: 'handled' }), text('Done.'));
    await say('I sent that, take it off');
    expect(fs.current.doc('attentionFindings', 'a1').status).toBe('confirmed');
    fake.reply(toolCall('update_attention_item', { itemId: 'a1', status: 'open' }), text('It is back.'));
    await say('No wait, put it back');
    expect(fs.current.doc('attentionFindings', 'a1').status).toBe('open');
    fake.reply(toolCall('update_attention_item', { itemId: 'zz', status: 'handled' }), text('Which one?'));
    await say('and the other one');
    expect(sentMessages()).toContain('no Attention item has the ID');
    fake.reply(toolCall('update_attention_item', { itemId: 'a1', status: 'promoted' }), text('Hm.'));
    await say('promote it');
    expect(fs.current.doc('attentionFindings', 'a1').status).toBe('open');
  });

  it('a list that cannot be read is said, never shown as empty', async () => {
    item('a1', { detectedAt: null });
    item('a4');
    fake.reply(text('I could not read it.'));
    await say('What is open?');
    expect(sentAll()).toContain('It could not be read just now');
  });
});
