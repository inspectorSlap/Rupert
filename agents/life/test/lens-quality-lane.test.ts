// An add-on can bring its own reads of the lens. They run once a day, after the wake, as a long-lane item of their own: the
// wake writes one and never fails on it, and the item runs the reads and nothing of the brief.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeFakeFirestore } from './helpers/fake-firestore';

const h = vi.hoisted(() => ({ fake: null as any, pipeline: vi.fn(), advance: vi.fn(), settled: vi.fn(), write: vi.fn(), refresh: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return h.fake.db; }, get admin() { return h.fake.admin; } }));
vi.mock('../src/miner/pipeline', () => ({ runBriefPipeline: h.pipeline }));
vi.mock('../src/brain/summaries', () => ({ advanceSummaries: h.advance, summariesSettled: h.settled }));
vi.mock('../src/brain/queue', () => ({ writeQueueItem: h.write }));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn() } }));

import { bindQualityRefresh, runLongItem } from '../src/brain/long-lane';
import { laneFor, lensQualityItemId } from '../src/brain/lanes';
import { COL } from '../src/firestore/collections';

const run = (payload: Record<string, any>) => runLongItem({ payload }, { deadlineMs: Date.now() + 1000 });

beforeEach(() => {
  bindQualityRefresh(h.refresh);
  h.fake = makeFakeFirestore();
  for (const f of [h.pipeline, h.advance, h.settled, h.write, h.refresh]) f.mockReset();
  h.settled.mockResolvedValue({ settled: true, pending: [] });
  h.write.mockResolvedValue('ok');
});

describe('the day\'s lens quality refresh', () => {
  it('is a long-lane event', () => expect(laneFor({ payload: { event: 'lens_quality' } })).toBe('long'));

  it('the wake writes it once its brief and summaries are done, under one fixed id per day', async () => {
    await h.fake.db.collection(COL.morningBrief).doc('2026-11-30').set({ meta: { done: true } });
    await run({ event: 'wake_detected', sessionDate: '2026-11-30' });
    expect(h.write).toHaveBeenCalledTimes(1);
    const [item, opts] = h.write.mock.calls[0];
    expect(item.payload).toEqual({ sessionDate: '2026-11-30', event: 'lens_quality' });
    expect(opts).toEqual({ docId: lensQualityItemId('2026-11-30') });
  });

  it('is not written while summaries are still owed (the wake item retries first)', async () => {
    await h.fake.db.collection(COL.morningBrief).doc('2026-11-30').set({ meta: { done: true } });
    h.settled.mockResolvedValueOnce({ settled: false, pending: ['weekly'] });
    await expect(run({ event: 'wake_detected', sessionDate: '2026-11-30' })).rejects.toThrow('summaries still owed');
    expect(h.write).not.toHaveBeenCalled();
  });

  it('a failed write never fails the wake', async () => {
    await h.fake.db.collection(COL.morningBrief).doc('2026-11-30').set({ meta: { done: true } });
    h.write.mockRejectedValueOnce(new Error('quota'));
    await expect(run({ event: 'wake_detected', sessionDate: '2026-11-30' })).resolves.toMatchObject({ brief: 'composed' });
  });

  it('the item runs the refresh, and nothing of the brief', async () => {
    h.refresh.mockResolvedValue({ heartbeatOk: true, surfaces: 3, decompositions: 2, alerts: 0 });
    await expect(run({ event: 'lens_quality', sessionDate: '2026-11-30' })).resolves.toMatchObject({ date: '2026-11-30', decompositions: 2 });
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.pipeline).not.toHaveBeenCalled();
  });
});
