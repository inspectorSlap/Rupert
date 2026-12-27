import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const lens = vi.hoisted(() => ({ deps: null as any }));
vi.mock('../src/platform/lens-call', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surfaceId: any, req: any) => actual.lensCall(surfaceId, req, lens.deps) };
});
vi.mock('../src/firestore/admin', () => ({
  db: { runTransaction: async () => false, collection: () => ({ doc: () => ({}) }) },
  admin: {},
}));
vi.mock('../src/gmail/labeler', () => ({
  moveToFolder:     vi.fn(async () => {}),
  applyFilterLabel: vi.fn(async () => {}),
  applyLabel:       vi.fn(async () => {}),
}));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: vi.fn(async () => {}) }));
vi.mock('../src/firestore/db', () => ({
  getSenderMap: vi.fn(async () => ({})),
}));

import { FakeLens, lensDeps, overloaded, text, toolCall, type LensReply } from './helpers/fake-lens';
import { moveToFolder, applyFilterLabel } from '../src/gmail/labeler';
import { sendSystemAlert } from '../src/gchat/notify';
import { classifyEmailForSpam, classifyEmployeeEmail, processEmployeeMonitoring, processSpamFilter } from '../src/filter/spam-filter';
import { GMAIL_LABELS } from '../src/config';

const mockMove = vi.mocked(moveToFolder);

let fake: FakeLens;
const answers = (...replies: LensReply[]) => fake.reply(...replies);
const spamCall = (input: unknown) => toolCall('report_spam_classification', input);

const mkEmail = (over: Record<string, unknown> = {}) => ({
  messageId: 'm-1',
  subject:   'Big sale on widgets',
  from:      'Sender <sender@random-external.com>',
  fromEmail: 'sender@random-external.com',
  toEmails:  ['robin.ellis@northstar.example'],
  ccEmails:  [],
  body:      'Buy now, limited time offer',
  snippet:   'Buy now',
  ...over,
} as any);

beforeEach(() => {
  vi.clearAllMocks();
  process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
});
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

describe('classifyEmailForSpam — request contract (a)', () => {
  it('sends the Rule-1 forced-tool spam-filter request, with the columns the contract declares', async () => {
    answers(spamCall({ category: 'spam', reasoning: 'junk' }));
    await classifyEmailForSpam(mkEmail(), ['@known.com']);

    expect(fake.requests).toHaveLength(1);
    const sent = fake.requests[0];
    expect(sent.surfaceId).toBe('pm.spam-filter-v1');
    expect(sent.tools[0].name).toBe('report_spam_classification');
    expect(sent.toolChoice).toEqual({ type: 'tool', name: 'report_spam_classification' });
    expect(sent.maxOutputTokens).toBe(256);
    expect(sent).not.toHaveProperty('lightSourceIdOverride');

    const columns = fake.events[0].substrate.columns;
    expect(columns['swarm.intent']).toBe('spam-filter');
    expect(columns['light_source.model']).toBe('anthropic/claude-haiku/5-5');
    expect(columns['spam.kind']).toBe('inbound-triage');
    expect(columns['classification_model_anthropic']).toBe('claude-haiku-5-5');
    expect(columns['recipient_count']).toBe('1');
    expect(columns['prompt_versions.spam_filter']).toMatch(/^[0-9a-f]{40}$/);
    expect(columns['firestore_versions.spam_whitelist']).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('classifyEmailForSpam — response handling (b)', () => {
  it('reads the forced tool_use input → category', async () => {
    answers(spamCall({ category: 'promotional', reasoning: 'newsletter' }));
    expect((await classifyEmailForSpam(mkEmail())).category).toBe('promotional');
  });

  it('THE BUG CLASS: forced tool, but no tool_use came back → safe default unsure', async () => {
    answers({ content: [] });
    expect((await classifyEmailForSpam(mkEmail())).category).toBe('unsure');
  });

  it('defensive text fallback: parses legacy freeform JSON if that is all that came back', async () => {
    answers(text(JSON.stringify({ category: 'sales', reasoning: 'cold outreach' })));
    expect((await classifyEmailForSpam(mkEmail())).category).toBe('sales');
  });

  it('prose with no JSON at all → unsure, not a throw', async () => {
    answers(text('I cannot classify this email.'));
    expect((await classifyEmailForSpam(mkEmail())).category).toBe('unsure');
  });

  it('a tool call missing a required field → unsure (schema guard)', async () => {
    answers(spamCall({ category: 'spam' }));
    expect((await classifyEmailForSpam(mkEmail())).category).toBe('unsure');
  });

  it('an invalid category from the model → unsure (schema guard)', async () => {
    answers(spamCall({ category: 'definitely-not-a-category', reasoning: 'x' }));
    expect((await classifyEmailForSpam(mkEmail())).category).toBe('unsure');
  });

  it.each([
    ['the lens is unreachable', { network: 'lens-unreachable' }, 'lens-unreachable'],
    ['the lens answers 500', { http: 500, error: 'lens exploded' }, 'lens exploded'],
    ['the vendor is overloaded', overloaded(529), 'overloaded_error'],
  ])('%s: never propagates, stays unsure with the reason', async (_n, reply, reason) => {
    answers(reply as LensReply);
    const res = await classifyEmailForSpam(mkEmail());
    expect(res.category).toBe('unsure');
    expect(res.reasoning).toContain(reason);
  });
});

describe('processSpamFilter — routing', () => {
  it('exempt sender (internal @northstar.example) short-circuits: no LLM, no move', async () => {
    await processSpamFilter(mkEmail({ fromEmail: 'anyone@northstar.example' }));
    expect(fake.requests).toEqual([]);
    expect(mockMove).not.toHaveBeenCalled();
  });

  it.each(['spam', 'promotional', 'sales'])('%s → moves to the monitored folder', async (category) => {
    answers(spamCall({ category, reasoning: 'junk' }));
    await processSpamFilter(mkEmail());
    expect(mockMove).toHaveBeenCalledWith('m-1', GMAIL_LABELS.spamMonitored);
  });

  it('legitimate → left in the inbox (no move)', async () => {
    answers(spamCall({ category: 'legitimate', reasoning: 'client' }));
    await processSpamFilter(mkEmail({ fromEmail: 'ceo@random-external.com' }));
    expect(mockMove).not.toHaveBeenCalled();
  });

  it('unsure → left in the inbox (no move)', async () => {
    answers({ content: [] });
    await processSpamFilter(mkEmail({ fromEmail: 'ambiguous@random-external.com' }));
    expect(mockMove).not.toHaveBeenCalled();
  });

  it.each([
    ['unreachable', { network: 'ECONNRESET' }],
    ['refusing the call', { http: 503 }],
    ['passing on a vendor failure', overloaded(529)],
  ])('with the lens %s, the mail stays in the inbox and the pipeline carries on', async (_n, reply) => {
    answers(reply as LensReply);
    await expect(processSpamFilter(mkEmail())).resolves.toBeUndefined();
    expect(mockMove).not.toHaveBeenCalled();
    expect(applyFilterLabel).not.toHaveBeenCalled();
  });
});

describe('employee triage with no verdict', () => {
  const email = { messageId: 'm1', from: 'e', fromEmail: 'e@x.com', subject: 's', body: 'b', snippet: 'b', ccEmails: [], toEmails: [] } as any;
  const verdict = (input: unknown) => toolCall('report_employee_classification', input);

  it.each([
    ['the lens is unreachable', { network: 'lens down' }, 'lens down'],
    ['the vendor fails', overloaded(529), 'overloaded_error'],
    ['the reply has no verdict', text('I cannot tell.'), 'Cannot parse JSON'],
    ['the reply is empty', { content: [] }, 'Validation failed'],
    ['the tool input is malformed', verdict({ isBusinessRelated: 'maybe', reasoning: 'r' }), 'Validation failed'],
  ])('%s: marks it failed, keeps the mail in the inbox and tells Robin', async (_n, reply, reason) => {
    answers(reply as LensReply);
    expect(await classifyEmployeeEmail(email)).toMatchObject({ failed: true, isBusinessRelated: false, reasoning: expect.stringContaining(reason) });
    vi.clearAllMocks();

    answers(reply as LensReply);
    await processEmployeeMonitoring(email);
    expect(moveToFolder).not.toHaveBeenCalled();
    expect(applyFilterLabel).not.toHaveBeenCalled();
    expect(sendSystemAlert).toHaveBeenCalledWith('Employee email not triaged', expect.stringContaining('e@x.com'), 'warning');
  });

  it('still archives a personal email once it has a verdict, and raises no alert', async () => {
    answers(verdict({ isBusinessRelated: false, reasoning: 'personal' }));
    await processEmployeeMonitoring(email);
    expect(moveToFolder).toHaveBeenCalledWith('m1', 'e@x.com');
    expect(sendSystemAlert).not.toHaveBeenCalled();
  });

  it('files a business email Robin isn\'t on under the Employee label', async () => {
    answers(verdict({ isBusinessRelated: true, reasoning: 'client' }));
    await processEmployeeMonitoring(email);
    expect(applyFilterLabel).toHaveBeenCalledWith('m1', GMAIL_LABELS.employee);
    expect(moveToFolder).toHaveBeenCalledWith('m1', 'e@x.com');
  });
});
