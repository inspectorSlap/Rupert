import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeFakeFirestore } from './helpers/fake-firestore';

const h = vi.hoisted(() => ({ fake: null as any, pipeline: vi.fn(), advance: vi.fn(), settled: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return h.fake.db; }, get admin() { return h.fake.admin; } }));
vi.mock('../src/miner/pipeline', () => ({ runBriefPipeline: h.pipeline }));
vi.mock('../src/brain/summaries', () => ({ advanceSummaries: h.advance, summariesSettled: h.settled }));
vi.mock('../src/brain/queue', () => ({ writeQueueItem: vi.fn() }));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn() } }));

import { runLongItem } from '../src/brain/long-lane';
import { COL } from '../src/firestore/collections';

const ITEM = { payload: { event: 'wake_detected', sessionDate: '2026-11-07' } };
const run = () => runLongItem(ITEM, { deadlineMs: Date.now() + 1000 });
const briefDone = () => h.fake.db.collection(COL.morningBrief).doc('2026-11-07').set({ meta: { done: true } });

beforeEach(() => {
  h.fake = makeFakeFirestore();
  h.pipeline.mockReset(); h.advance.mockReset(); h.settled.mockReset();
  h.settled.mockResolvedValue({ settled: true, pending: [] });
});

describe('the wake item on a retry', () => {
  it('composes the brief, then settles the summaries', async () => {
    h.pipeline.mockImplementation(async () => { await briefDone(); });
    await expect(run()).resolves.toMatchObject({ brief: 'composed', summaries: 'settled' });
    expect(h.pipeline).toHaveBeenCalledTimes(1);
  });

  it('does not recompose or resend a brief that went out when the summaries failed', async () => {
    await briefDone();
    h.settled.mockResolvedValueOnce({ settled: false, pending: ['weekly'] });
    await expect(run()).rejects.toThrow('summaries still owed for 2026-11-07: weekly');
    await expect(run()).resolves.toMatchObject({ summaries: 'settled' });
    expect(h.pipeline).not.toHaveBeenCalled();
  });

  it('fails the item, so it retries, when the pipeline leaves no card', async () => {
    h.pipeline.mockResolvedValue(undefined);
    await expect(run()).rejects.toThrow('did not compose');
    expect(h.advance).not.toHaveBeenCalled();
  });
});
