import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fs: null as any, quality: [] as any[] }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../src/firestore/admin', async () => {
  const { fakeFirestore } = await import('./helpers/fake-firestore');
  h.fs = fakeFirestore();
  return { db: h.fs.db, admin: h.fs.admin };
});
vi.mock('../src/firestore/db', () => ({}));
vi.mock('../src/gmail/reader', () => ({ fetchEmailByMessageId: vi.fn() }));
vi.mock('../src/reconciliation/analyzer', () => ({ getReconciliationAnalysis: vi.fn() }));
vi.mock('../src/reconciliation/executor', () => ({ executeReconciliation: vi.fn() }));
vi.mock('../src/quality/schema', () => ({ writeQualityFailure: async (failure: any) => { h.quality.push(failure); } }));
vi.mock('../src/hil/bigquery', () => ({
  writePairToBigQuery: async () => undefined,
  fetchFewShotExamplesBQ: async () => { throw new Error('no BigQuery in tests'); },
}));

import { closestDraft, isTrainingPair } from '../src/gmail/sent-router';
import { captureHilSignal } from '../src/hil/training';
import { fetchFewShotExamples } from '../src/hil/retriever';

const RECEIPT = 'Hey Maya-\n\nGot it. I have the team preparing the banner now and will update you as soon as it is published.\n\nTalk soon!\nRobin';
const DONE = 'Hey Maya-\n\nThe spring banner is published and live, so the home page is current and no longer showing the old offer.\n\nTalk soon!\nRobin';
const draft = (id: string, body: string, over: Record<string, any> = {}): any =>
  ({ id, taskId: 't1', draftId: `gd-${id}`, toEmail: 'maya.lin@harbor.example', body, ...over });
const sent = (body: string, toEmails = ['Maya.Lin@Harbor.example']): any =>
  ({ messageId: 'm1', threadId: 'th1', subject: 'Re: banner', body, toEmails, ccEmails: [], sender: { brand: 'tideline' } });

beforeEach(() => {
  for (const id of h.fs.ids('hilTrainingPairs')) h.fs.db.collection('hilTrainingPairs').doc(id).delete();
  h.quality.length = 0;
});

describe('which sent emails are training pairs', () => {
  it('the draft sent as written or edited to its client is a pair', () => {
    expect(isTrainingPair(draft('a', DONE), sent(DONE))).toBe(true);
    expect(isTrainingPair(draft('a', DONE), sent(DONE.replace('so the site is back up', 'and the site is up')))).toBe(true);
  });
  it('a forward to the dev team is not, even carrying the draft text', () => {
    expect(isTrainingPair(draft('a', DONE), sent(DONE, ['dev@northstar.example']))).toBe(false);
  });
  it("Robin's own reply is not an edit of the draft", () => {
    expect(isTrainingPair(draft('a', DONE), sent("here is the missing file!\n\nRobin"))).toBe(false);
  });
  it('with a receipt and a completion draft open, the pair is with the one that was sent', () => {
    expect(closestDraft([draft('receipt', RECEIPT), draft('done', DONE)], DONE)?.id).toBe('done');
    expect(closestDraft([draft('receipt', RECEIPT), draft('done', DONE)], RECEIPT)?.id).toBe('receipt');
    expect(closestDraft([], DONE)).toBeNull();
  });
});

describe('captured pair', () => {
  it("is filed under the draft's brand and recipient, not the sender's default brand", async () => {
    await captureHilSignal(draft('a', DONE, { brandId: 'harbor' }), sent(DONE));
    const [id] = h.fs.ids('hilTrainingPairs');
    expect(h.fs.doc('hilTrainingPairs', id)).toMatchObject({ brandId: 'harbor', toEmail: 'maya.lin@harbor.example', draftDocId: 'a', editRatio: 0 });
  });
  it('falls back to the brand the sweep recorded, then to unknown', async () => {
    await captureHilSignal(draft('a', DONE, { facets: { brandId: 'meridian' } }), sent(DONE));
    await captureHilSignal(draft('b', DONE), sent(DONE));
    expect(h.fs.ids('hilTrainingPairs').map((id: string) => h.fs.doc('hilTrainingPairs', id).brandId)).toEqual(['meridian', 'unknown']);
  });
});

describe('few-shot examples', () => {
  const pair = (id: string, editRatio: number) => h.fs.seed('hilTrainingPairs', id, {
    brandId: 'harbor', subject: id, originalDraft: DONE, sentBody: DONE, wasEdited: editRatio > 0.1, editRatio,
  });
  it('never include a pair whose sent text was not the draft', async () => {
    pair('forward', 0.94); pair('own', 0.71); pair('edited', 0.32); pair('accepted', 0.02);
    const examples = await fetchFewShotExamples('harbor', undefined, 3);
    expect(examples.map(e => e.subject)).toEqual(['edited', 'accepted']);
  });
  it('a brand left with one usable pair gets no examples', async () => {
    pair('forward', 0.94); pair('own', 0.71); pair('edited', 0.32);
    expect(await fetchFewShotExamples('harbor', undefined, 3)).toEqual([]);
  });
});
