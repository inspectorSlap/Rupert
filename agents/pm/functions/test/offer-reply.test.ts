import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));
vi.mock('../src/gchat/proactive', () => ({ sendProactiveChatMessage: vi.fn(async () => true), purgeStaleProposalsFromChatHistory: vi.fn() }));

import { handleOfferReply } from '../src/calendar/meeting';
import { sendProactiveChatMessage } from '../src/gchat/proactive';
import { fakeFirestore } from './helpers/fake-firestore';

const HOUR = 3_600_000;
const slot = (label: string, hours: number) => ({ label, start: new Date(Date.now() + hours * HOUR).toISOString(), end: new Date(Date.now() + (hours + 0.5) * HOUR).toISOString() });
const SLOTS = [slot('Mon 9:00', 24), slot('Mon 9:30', 25), slot('Mon 10:00', 26)];
const held = (over: Record<string, unknown> = {}) => fs.current.seed('pendingMeetings', 'meeting-1', {
  threadId: 't-1', fromEmail: 'dana.reyes@client.test', fromName: 'Dana Reyes', subject: 'Banner', status: 'held',
  proposedSlots: SLOTS, offeredSlots: [SLOTS[1].start], createdAt: { toMillis: () => Date.now() - HOUR }, ...over,
});
const reply = (over: Record<string, unknown> = {}) => handleOfferReply({
  messageId: 'm-2', threadId: 't-1', from: 'Dana Reyes', fromEmail: 'dana.reyes@client.test',
  body: '9:30 monday works!\n\nOn Sun, Dec 27, 2026 at 9:52 AM Sam <sam@studio.test> wrote:\n> I could do Monday at 9:30.\n', ...over,
} as any);

beforeEach(() => { vi.clearAllMocks(); fs.current = fakeFirestore(); });

it('brings the answer to chat, with the held time ready to book by its number', async () => {
  held();
  await reply();
  const [message, options] = vi.mocked(sendProactiveChatMessage).mock.calls[0];
  for (const words of ['Dana Reyes', '"9:30 monday works!"', '2. Mon 9:30', '"invite 2"', 'Meeting ID: meeting-1']) expect(message).toContain(words);
  expect(message).not.toMatch(/wrote:|Mon 9:00|Mon 10:00/);
  expect(options).toEqual({ recordInHistory: true });
  expect(fs.current.doc('pendingMeetings', 'meeting-1')).toMatchObject({ status: 'held', reply: { text: '9:30 monday works!' } });
});

it.each([
  ['another thread', {}, { threadId: 't-2' }],
  ['a request nobody was offered times for', { status: 'pending' }, {}],
  ['a time that has passed', { proposedSlots: [slot('Mon 9:30', -1)], offeredSlots: [slot('Mon 9:30', -1).start] }, {}],
  ['a hold from before offers were recorded', { offeredSlots: undefined }, {}],
])('stays quiet for %s', async (_, meeting, email) => {
  held(meeting);
  await reply(email);
  expect(sendProactiveChatMessage).not.toHaveBeenCalled();
});
