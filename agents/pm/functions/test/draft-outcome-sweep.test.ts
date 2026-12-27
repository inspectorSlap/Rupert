import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  fs: null as any,
  threads: new Map<string, any[]>(),
  goneDrafts: new Set<string>(),
  bodies: new Map<string, string>(),
  gmailCalls: [] as string[],
  cfg: { pipelineSweepEnabled: true, pipelineStaleDays: 7 },
}));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', async () => {
  const { fakeFirestore } = await import('./helpers/fake-firestore');
  h.fs = fakeFirestore();
  return { db: h.fs.db, admin: h.fs.admin };
});
vi.mock('../src/firestore/config', () => ({ getConfig: async () => h.cfg }));
vi.mock('../src/gmail/auth', () => ({
  getGmailApi: () => ({ users: {
    threads: { get: async ({ id }: any) => {
      h.gmailCalls.push(`threads.get ${id}`);
      const messages = h.threads.get(id);
      if (messages === null) throw Object.assign(new Error('Backend Error'), { code: 500 });
      if (!messages) throw Object.assign(new Error('Requested entity was not found.'), { code: 404 });
      return { data: { messages } };
    } },
    drafts: { get: async ({ id }: any) => {
      h.gmailCalls.push(`drafts.get ${id}`);
      if (h.goneDrafts.has(id)) throw Object.assign(new Error('Requested entity was not found.'), { code: 404 });
      return { data: { id } };
    } },
  } }),
}));
vi.mock('../src/gmail/reader', () => ({
  fetchEmailByMessageId: async (id: string) => ({ body: h.bodies.get(id) ?? '' }),
}));

import { GMAIL_USER } from '../src/config';
import { runDraftOutcomeSweep } from '../src/gmail/draft-outcome-sweep';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T15:00:00Z');
const at = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
const BODY = 'Hey Maya-\n\nThe spring banner is published and live, so the home page is current and no longer showing the old offer.\n\nTalk soon!\nRobin';

const message = (id: string, atMs: number, from: string, to: string, labels: string[], extra: Record<string, string> = {}) => ({
  id, internalDate: String(atMs), labelIds: labels,
  payload: { headers: [{ name: 'From', value: from }, { name: 'To', value: to },
    ...Object.entries(extra).map(([name, value]) => ({ name, value }))] },
});
const fromClient = (id: string, atMs: number, labels: string[] = []) =>
  message(id, atMs, 'Maya Lin <maya.lin@harbor.example>', GMAIL_USER, labels);
const fromOperator = (id: string, atMs: number, to = 'Maya Lin <Maya.Lin@Harbor.example>', extra = {}) =>
  message(id, atMs, `Robin <${GMAIL_USER}>`, to, ['SENT'], extra);

const seedDraft = (id: string, over: Record<string, any> = {}) => h.fs.seed('emailDrafts', id, {
  taskId: 'task1', threadId: `thread-${id}`, draftId: `gd-${id}`, toEmail: 'maya.lin@harbor.example',
  body: BODY, draftType: 'completion', dismissed: false, createdAt: at(T0), ...over,
});
const sweep = (ageDays = 1) => runDraftOutcomeSweep(new Date(T0 + ageDays * DAY));
const stored = (id: string) => h.fs.doc('emailDrafts', id);

beforeEach(() => {
  for (const name of ['emailDrafts', 'clickupTasks', 'classifications', 'hilTrainingPairs']) {
    for (const id of h.fs.ids(name)) h.fs.db.collection(name).doc(id).delete();
  }
  h.threads.clear(); h.goneDrafts.clear(); h.bodies.clear(); h.gmailCalls.length = 0;
  h.cfg = { pipelineSweepEnabled: true, pipelineStaleDays: 7 };
  h.fs.seed('clickupTasks', 'task1', { listId: 'L1', listName: 'tideline Pro', listKey: 'tideline_pro', urgencyTier: 'high', suggestedMode: 'draft', classificationId: 'c1' });
  h.fs.seed('classifications', 'c1', { brand: 'harbor', action: 'create', threadId: 'thread-a' });
});

describe('draft outcome sweep', () => {
  it('a draft Robin sent as written closes as sent, with the reply and the hours it took', async () => {
    seedDraft('a');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY), fromOperator('m2', T0 + 2 * 3_600_000)]);
    h.bodies.set('m2', BODY);
    const result = await sweep();
    expect(result).toMatchObject({ ok: true, checked: 1, closed: 1, outcomes: { sent: 1 } });
    expect(stored('a')).toMatchObject({ outcome: 'sent', outcomeBy: 'sweep', replyMessageId: 'm2', editRatio: 0, hoursToOutcome: 2, dismissed: true });
    expect(stored('a').pipelineStatus).toBeUndefined();
  });

  it('a reply in their own words closes as own-reply; a forward to the dev team does not close it', async () => {
    seedDraft('a'); seedDraft('b');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY), fromOperator('m2', T0 + 60_000)]);
    h.bodies.set('m2', "here is the missing file!\n\nRobin");
    h.threads.set('thread-b', [fromClient('m3', T0 - DAY, ['INBOX', 'UNREAD']), fromOperator('m4', T0 + 60_000, 'dev@northstar.example')]);
    h.bodies.set('m4', BODY);
    await sweep();
    expect(stored('a').outcome).toBe('own-reply');
    expect(stored('b')).toMatchObject({ dismissed: false, pipelineStatus: 'in-inbox' });
  });

  it("Rupert's own automatic send on the thread is not Robin's answer", async () => {
    seedDraft('a');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY), fromOperator('m2', T0 + 60_000, 'maya.lin@harbor.example', { 'X-Rupert-Author': 'rupert' })]);
    h.bodies.set('m2', BODY);
    await sweep();
    expect(stored('a')).toMatchObject({ dismissed: false, pipelineStatus: 'waiting' });
  });

  it('a thread held in the inbox stays open at 90 days; out of the inbox it ages out', async () => {
    seedDraft('a'); seedDraft('b');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    h.threads.set('thread-b', [fromClient('m2', T0 - DAY)]);
    const result = await sweep(90);
    expect(result.open).toEqual({ 'in-inbox': 1, waiting: 0 });
    expect(stored('a')).toMatchObject({ dismissed: false, pipelineStatus: 'in-inbox', thread: { inInbox: true, messageCount: 1 } });
    expect(stored('b')).toMatchObject({ dismissed: true, outcome: 'not-sent', outcomeReason: 'aged-out' });
  });

  it('a read thread is not held, however full the inbox: it ages out like an archived one', async () => {
    seedDraft('a');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY, ['INBOX'])]);
    const result = await sweep(90);
    expect(result.open).toEqual({ 'in-inbox': 0, waiting: 0 });
    expect(stored('a')).toMatchObject({ outcome: 'not-sent', outcomeReason: 'aged-out', thread: { inInbox: false } });
  });

  it('opening an old held thread starts the stale window; it does not close the draft at once', async () => {
    seedDraft('a');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    await sweep(90);
    expect(stored('a')).toMatchObject({ pipelineStatus: 'in-inbox', held: true });
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY, ['INBOX'])]);
    await sweep(91);
    expect(stored('a')).toMatchObject({ dismissed: false, pipelineStatus: 'waiting', held: false });
    await sweep(97);
    expect(stored('a').dismissed).toBe(false);
    await sweep(99);
    expect(stored('a')).toMatchObject({ outcome: 'not-sent', outcomeReason: 'aged-out' });
  });

  it('a deleted Gmail draft closes as not sent; a thread Gmail lost closes as thread-gone', async () => {
    seedDraft('a'); seedDraft('b');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    h.goneDrafts.add('gd-a');
    await sweep();
    expect(stored('a')).toMatchObject({ outcome: 'not-sent', outcomeReason: 'draft-deleted' });
    expect(stored('b')).toMatchObject({ outcome: 'not-sent', outcomeReason: 'thread-gone' });
  });

  it('the receipt draft is superseded when a completion draft follows on the same thread', async () => {
    seedDraft('a', { threadId: 't', draftType: 'receipt' });
    seedDraft('b', { threadId: 't', createdAt: at(T0 + 3_600_000) });
    h.threads.set('t', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    await sweep();
    expect(stored('a').outcome).toBe('superseded');
    expect(stored('b')).toMatchObject({ dismissed: false, pipelineStatus: 'in-inbox' });
  });

  it('records client, brand, list, type facets once, and refiles the training pair under that brand', async () => {
    seedDraft('a');
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    h.fs.seed('hilTrainingPairs', 'p1', { draftDocId: 'a', brandId: 'tideline' });
    await sweep();
    expect(stored('a').facets).toEqual({
      brandId: 'harbor', clientEmail: 'maya.lin@harbor.example', clientDomain: 'harbor.example',
      listId: 'L1', listName: 'tideline Pro', listKey: 'tideline_pro',
      urgencyTier: 'high', suggestedMode: 'draft', classifiedAction: 'create',
    });
    expect(h.fs.doc('hilTrainingPairs', 'p1')).toMatchObject({ brandId: 'harbor', brandCorrectedFrom: 'tideline' });
    const writes = h.fs.writes.length;
    await sweep();
    expect(h.fs.writes.slice(writes).map(w => w.path)).toEqual(['systemHealth/pipeline-sweep']);
  });

  it('labels older closed records: a reply found is the outcome, none found is not-sent/dismissed', async () => {
    seedDraft('a', { dismissed: true, cancelledAt: at(T0 + DAY) });
    seedDraft('b', { dismissed: true });
    h.threads.set('thread-a', [fromClient('m1', T0 - DAY)]);
    h.threads.set('thread-b', [fromClient('m2', T0 - DAY), fromOperator('m3', T0 + 60_000)]);
    h.bodies.set('m3', BODY.replace('so the home page is current and no longer showing the old offer', 'and I checked it on phone and desktop'));
    const result = await sweep(30);
    expect(result).toMatchObject({ backfilled: 2, closed: 0 });
    expect(stored('a')).toMatchObject({ outcome: 'not-sent', outcomeReason: 'dismissed', hoursToOutcome: 24 });
    expect(stored('b').outcome).toBe('sent-edited');
    expect(h.gmailCalls.some(call => call.startsWith('drafts.get'))).toBe(false);
  });

  it('leaves automatic sends to their own queue, and does nothing when switched off', async () => {
    seedDraft('a', { delivery: 'auto-send' });
    seedDraft('b');
    h.cfg.pipelineSweepEnabled = false;
    expect(await sweep(30)).toMatchObject({ skipped: true, checked: 0 });
    h.cfg.pipelineSweepEnabled = true;
    h.threads.set('thread-b', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    expect((await sweep(30)).checked).toBe(1);
    expect(stored('a').pipelineStatus).toBeUndefined();
  });

  it('a Gmail failure on one thread leaves that draft open and the rest of the sweep running', async () => {
    seedDraft('a'); seedDraft('b');
    h.threads.set('thread-a', null as any);
    h.threads.set('thread-b', [fromClient('m1', T0 - DAY, ['INBOX', 'UNREAD'])]);
    const result = await sweep();
    expect(result).toMatchObject({ ok: true, failed: 1, checked: 2 });
    expect(stored('a')).toMatchObject({ dismissed: false });
    expect(stored('a').outcome).toBeUndefined();
    expect(stored('b').pipelineStatus).toBe('in-inbox');
  });
});
