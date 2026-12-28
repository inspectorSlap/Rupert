import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: { firestore: Object.assign(() => ({}), { Timestamp: {} }) } }));
vi.mock('firebase-admin', () => { const firestore = () => ({}); return { firestore, default: { firestore } }; });
vi.mock('../src/firestore/config', async original => ({ ...await original<object>(), getConfig: async () => ({ draftModel: 'claude-sonnet-5-5', responseMode: 'draft-only' }) }));
vi.mock('../src/skills/voice-reader', () => ({ loadVoiceSkill: async () => null }));
vi.mock('../src/skills/narrative-reader', () => ({ loadNarrativeSkill: async () => null }));
vi.mock('../src/personas/schema', async original => ({ ...await original<object>(), getPersonaDoc: async () => null }));
vi.mock('../src/platform/swarm-llm', () => ({ swarmLLM: vi.fn(), anthropicModelToCanonical: (m: string) => m }));
vi.mock('../src/gmail/auth', () => { const gmail = { users: {
  threads: { get: async () => ({ data: { messages: [] } }) }, messages: { get: async () => ({ data: { payload: { headers: [] } } }), modify: async () => ({}) },
  drafts: { create: async () => ({ data: { id: 'd-1', message: { id: 'm-9' } } }) } } }; return { getGmailApi: () => gmail }; });

import { createEmailDraft, greetingOnItsOwnLine } from '../src/gmail/drafts';
import { swarmLLM } from '../src/platform/swarm-llm';

const write = async (ticketStatusAtCallTime: string, answer: any = { type: 'text', text: 'Hey Dana- Hello there' }, more: object = {}) => {
  vi.mocked(swarmLLM).mockResolvedValue({ content: [answer] } as any);
  const draft = await createEmailDraft({ toEmail: 'dana@client.test', toName: 'Dana Reyes', subject: 'Banner', emailBody: 'Please swap the banner.', taskName: 'Swap the banner',
    taskComments: [], threadId: 't-1', messageId: 'm-1', ticketStatusAtCallTime, ...more } as any);
  const { system, user } = vi.mocked(swarmLLM).mock.calls.at(-1)![0] as any;
  return { asked: `${system}\n${user}`, body: draft.body };
};
const DONE = 'letting the client know their work is done and ready to review';
beforeEach(() => vi.clearAllMocks());

describe('what a reply may say at each status', () => {
  it.each([
    ['to do', 'has not started'], ['in progress', 'is being worked on'], ['in review', 'is built and in internal review'],
  ])('at "%s" the writer is told the request %s, and never that it is done', async (status, news) => {
    const { asked } = await write(status);
    expect(asked).toContain(news);
    expect(asked).toContain('CRITICAL STATE-FIDELITY RULE');
    expect(asked).not.toContain(DONE);
    expect(asked).not.toContain('Work completed:');
    expect((await write(status, { type: 'none' })).body).not.toMatch(/work is done/i);
  });

  it.each(['validate', 'approved', 'deployed', 'complete', 'live'])('at "%s" it is still told the work is done', async status => {
    const { asked } = await write(status);
    expect(asked).toContain(DONE);
    expect(asked).toContain('- Body: 2-4 sentences — lead with what was done, not an acknowledgment\n\n- Sign-off');
    expect(asked).toContain('Work completed: Swap the banner');
  });
});

describe('a thread that asked for work and a meeting', () => {
  const answer = { type: 'text', text: 'Hey Dana- Hello' };
  it('keeps the meeting out of the reply about the work', async () => {
    for (const status of ['in progress', 'complete']) {
      expect((await write(status, answer, { meetingHandledSeparately: true })).asked).toContain('write ONLY about the work');
      expect((await write(status, answer)).asked).not.toContain('write ONLY about the work');
    }
  });
  it('keeps the work out of the reply about the meeting', async () => {
    const booked = { meetingStart: '2027-01-07T15:30:00Z', meetingLabel: 'Zoom' };
    expect((await write('unknown', answer, { ...booked, workHandledSeparately: true })).asked).toContain('write ONLY about the meeting');
    expect((await write('unknown', answer, booked)).asked).not.toContain('write ONLY about the meeting');
  });
});

describe('the ticket status the judge is given', () => {
  const answer = { type: 'text', text: 'Hey Dana- Hello' };
  const booked = { meetingStart: '2027-01-07T15:30:00Z', meetingLabel: 'Zoom' };
  it.each([
    ['times offered', { offerTimesContext: { slotLabels: ['Thursday, Jan 7 at 10:30 AM'] } }, 'none'],
    ['a meeting booked', booked, 'none'],
    ['a meeting booked, the work answered elsewhere', { ...booked, hasTicket: false, workHandledSeparately: true }, 'none'],
    ['a meeting booked that also covers a ticket', { ...booked, hasTicket: true }, 'unknown'],
    ['a receipt', { isReceiptAck: true }, 'receipt_ack'],
    ['a ticket whose status could not be read', { ticketStatusAtCallTime: 'unknown' }, 'unknown'],
    ['a ticket under way', { ticketStatusAtCallTime: 'in progress' }, 'in progress'],
  ])('%s: %#', async (_name, more, status) => {
    await write(undefined as any, answer, more);
    expect((vi.mocked(swarmLLM).mock.calls.at(-1)![0] as any).substrate['draft.ticket_status_at_call_time']).toBe(status);
  });
  it('changes nothing the writer reads', async () => {
    expect((await write(undefined as any, answer, booked)).asked).toBe((await write('unknown', answer, booked)).asked);
  });
});

describe('the greeting', () => {
  it.each([
    ['Hey Dana- The page is live.', 'Dana', 'Hey Dana-\n\nThe page is live.'],
    ['Hey Dana-The page is live.', 'Dana', 'Hey Dana-\n\nThe page is live.'],
    ['Good morning Jean-Paul, It is live.', 'Jean-Paul', 'Good morning Jean-Paul,\n\nIt is live.'],
  ])('%s gets its own line', (body, name, fixed) => expect(greetingOnItsOwnLine(body, name)).toBe(fixed));

  it.each([['Hey Dana-\n\nIt is live.', 'Dana'], ['Dana, it is live.', 'Dana'], ['Hey Jean-Paul- It is live.', 'Jean'], ['Hey Danae, it is live.', 'Dana']])(
    'leaves %j alone', (body, name) => expect(greetingOnItsOwnLine(body, name)).toBe(body));

  it('is applied to the draft', async () => expect((await write('live')).body).toBe('Hey Dana-\n\nHello there'));
});
