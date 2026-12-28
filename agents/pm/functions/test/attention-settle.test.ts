/** An email the operator sends clears the Attention items it settles. The real code and lens client run on an in-memory Firestore; the model and Gmail are faked. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const lens = vi.hoisted(() => ({ deps: null as any }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/platform/lens-call', async original => {
  const actual = await original<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surface: string, request: any) => actual.lensCall(surface, request, lens.deps) };
});
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));
const threads = vi.hoisted(() => ({ byId: {} as Record<string, any[]> }));
const mail = vi.hoisted(() => ({ api: null as any, full: {} as Record<string, any> }));
vi.mock('../src/gmail/auth', () => ({ getGmailClient: () => ({}), getCalendarApi: vi.fn(), getGmailApi: () => mail.api }));
vi.mock('../src/gmail/reader', async original => ({
  ...await original<object>(), fetchPriorThreadContext: async (id: string) => threads.byId[id] ?? [], fetchEmailByMessageId: async (id: string) => mail.full[id] ?? null,
}));

import { FakeLens, lensDeps, text, toolCall } from './helpers/fake-lens';
import { fakeFirestore } from './helpers/fake-firestore';
import { settleBySentEmail, settledAlready } from '../src/attention/settle';
import { readOpenFindings, reviewFinding, upsertAttentionFinding } from '../src/attention/schema';

let fake: FakeLens;
const finding = (over: object = {}) => ({
  detectorId: 'followthrough', needleType: 'buried-request' as const, severity: 'medium' as const, confidence: 0.9, threadId: 't-robin', messageId: 'm1',
  subject: 'Spring launch', senderEmail: 'robin@client.test', when: '2026-12-22T21:38:00Z', evidence: 'Can you get the signed brief over to Sam?',
  resolutionState: 'unresolved' as const, selectionReason: 'aged', dedupKey: 'followthrough:thread:t-robin', windowDate: '2026-12-22', ...over,
});
const sent = (over: object = {}): any => ({
  messageId: 'sent-1', threadId: 't-sam', subject: 'Signed brief', from: 'Op', fromEmail: 'op@example.test', toEmails: ['sam@client.test'], ccEmails: [],
  sender: {}, date: 'Mon, 28 Dec 2026 14:05:00 +0000', body: 'Here it is.', snippet: '', attachments: [{ filename: 'brief-signed.pdf' }], ...over,
});
const answers = (...items: [item: number, settled: boolean, reason?: string][]) =>
  fake.reply(toolCall('report_settled', { items: items.map(([item, settled, reason = 'because']) => ({ item, reason, settled })) }));
const stored = (id: string) => fs.current.db.collection('attentionFindings').doc(id).get().then((d: any) => d.data());

beforeEach(() => {
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', 'fixture-token');
  fs.current = fakeFirestore();
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
  threads.byId = { 't-robin': [{ author: 'sender', from: 'Robin', date: 'Tue, 22 Dec 2026 21:38:00 +0000', body: 'Can you get the signed brief over to Sam?', messageId: 'm1' }] };
});

afterEach(() => vi.unstubAllEnvs());

it('clears a request by an email to someone else, in another thread, with the file attached', async () => {
  const { id } = await upsertAttentionFinding(finding());
  answers([1, true, 'Robin asked for the signed brief to reach Sam; it is attached to this email to Sam.']);
  expect(await settleBySentEmail(sent())).toEqual([id]);
  expect(await readOpenFindings()).toEqual([]);
  expect(await stored(id)).toMatchObject({ status: 'auto-resolved', settledBy: 'sent-1', resolutionDetail: expect.stringContaining('attached') });

  const asked = JSON.stringify(fake.requests[0]);
  for (const seen of ['To: sam@client.test', 'Attached: brief-signed.pdf', 'Can you get the signed brief over to Sam?', '9:05 AM']) expect(asked).toContain(seen);
  const [digest] = (await fs.current.db.collection('dailyDigests').get()).docs;
  expect(digest.data().actions).toEqual([expect.objectContaining({ type: 'attention-settled', reasoning: expect.stringContaining('Robin asked') })]);
});

it('clears only what it is sure of, and leaves a meeting alone', async () => {
  const a = await upsertAttentionFinding(finding());
  const b = await upsertAttentionFinding(finding({ threadId: 't2', dedupKey: 'd2', subject: 'Invoice' }));
  const meeting = await upsertAttentionFinding(finding({ needleType: 'important-meeting', dedupKey: 'd3', threadId: undefined }));
  const order = (await readOpenFindings()).filter(f => f.id !== meeting.id).map(f => f.id);
  answers([1, false], [2, true], [2, false], [9, true]);   // an item said twice both ways, and one that isn't there
  expect(await settleBySentEmail(sent())).toEqual([]);
  expect((await readOpenFindings()).map(f => f.id).sort()).toEqual([a.id, b.id, meeting.id].sort());
  answers([1, false], [2, true]);
  expect(await settleBySentEmail(sent({ messageId: 'sent-2' }))).toEqual([order[1]]);
});

it('asks nothing when nothing is open or the email was already checked, and closes nothing when the model fails', async () => {
  expect(await settleBySentEmail(sent())).toEqual([]);
  expect(fake.requests).toHaveLength(0);
  await upsertAttentionFinding(finding());
  fake.reply(text('Sorry'));
  expect(await settleBySentEmail(sent())).toEqual([]);
  expect(await settleBySentEmail(sent())).toEqual([]);
  expect(fake.requests).toHaveLength(1);
  expect(await readOpenFindings()).toHaveLength(1);
});

it('one he cleared himself comes back when the client writes again; one the operator closed does not', async () => {
  const { id } = await upsertAttentionFinding(finding());
  answers([1, true]);
  await settleBySentEmail(sent());
  expect(await upsertAttentionFinding(finding())).toEqual({ id, created: false });   // the same message
  expect(await upsertAttentionFinding(finding({ messageId: 'm2', evidence: 'And the invoice?' }))).toEqual({ id, created: true });
  expect((await readOpenFindings())[0]).toMatchObject({ id, evidence: 'And the invoice?' });
  await reviewFinding(id, 'dismissed');
  expect(await upsertAttentionFinding(finding({ messageId: 'm3' }))).toEqual({ id, created: false });
  expect(await reviewFinding('nope', 'open')).toBeNull();
});

it('a new item is checked against what was sent since its words were written, about that client only, and keeps why it is still open', async () => {
  const header = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }));
  const at = (iso: string) => String(Date.parse(iso));
  const asked = { id: 'm1', internalDate: at('2026-12-22T21:38:00Z'), payload: { mimeType: 'text/plain', body: { data: Buffer.from('Can you get the signed brief over to Sam?').toString('base64url') }, headers: header({ From: 'robin@client.test', To: 'op@example.test' }) } };
  const out: Record<string, any> = {
    s1: { id: 's1', threadId: 't-robin', internalDate: at('2026-12-22T22:00:00Z'), payload: { headers: header({ To: 'robin@client.test' }) } },
    s2: { id: 's2', threadId: 't-else', internalDate: at('2026-12-22T22:10:00Z'), payload: { headers: header({ To: 'someone@other.test' }) } },
    s3: { id: 's3', threadId: 't-sam', internalDate: at('2026-12-22T23:00:00Z'), payload: { headers: header({ To: 'sam@client.test' }) } },
  };
  const list = vi.fn(async () => ({ data: { messages: [{ id: 's3' }, { id: 's2' }, { id: 's1' }] } }));
  mail.api = { users: { threads: { get: async () => ({ data: { messages: [asked] } }) }, messages: { list, get: async ({ id }: any) => ({ data: out[id] }) } } };
  mail.full = { s1: sent({ messageId: 's1', threadId: 't-robin', toEmails: ['robin@client.test'], body: 'Will do.', attachments: [] }), s2: sent({ messageId: 's2' }), s3: sent({ messageId: 's3' }) };

  const { id } = await upsertAttentionFinding(finding());
  answers([1, false, 'Only a promise to send it.']);
  answers([1, true, 'The signed brief went to Sam.']);
  expect(await settledAlready(id)).toBe(true);
  expect(fake.requests).toHaveLength(2);
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ q: `after:${Date.parse('2026-12-22T21:38:00Z') / 1000 + 1}` }));
  expect(JSON.stringify(fake.requests[0])).toContain('written by robin@client.test to op@example.test');
  expect(await stored(id)).toMatchObject({ status: 'auto-resolved', settledBy: 's3', sentChecks: [{ messageId: 's1', reason: 'Only a promise to send it.' }] });

  mail.api = { users: { threads: { get: async () => { throw new Error('Gmail is down'); } }, messages: { list: async () => { throw new Error('Gmail is down'); } } } };
  const other = await upsertAttentionFinding(finding({ dedupKey: 'd9', threadId: 't9' }));
  expect(await settledAlready(other.id)).toBe(false);
  expect((await readOpenFindings()).map(f => f.id)).toEqual([other.id]);
});
