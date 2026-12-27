import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { makeFakeFirestore } from './helpers/fake-firestore';

const h = vi.hoisted(() => ({ fake: null as any, lensCall: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return h.fake.db; }, get admin() { return h.fake.admin; } }));
vi.mock('../src/platform/lens-call', () => ({ lensCall: h.lensCall }));

import { COL } from '../src/firestore/collections';
import { BrainCallFailed, settleFailedGroup } from '../src/brain/queue';
import { runTickDispatch } from '../src/brain/dispatcher';

const item = async (id: string, over: Record<string, unknown> = {}) => h.fake.db.collection(COL.tick_queue).doc(id).set({
  source: { type: 'signal_anomaly', id: 's' }, category: 'general', severity: 'info', summary: 'A stop closed', payload: {}, processed: false, lane: 'fast',
  createdAt: h.fake.admin.firestore.Timestamp.fromMillis(1000), expiresAt: h.fake.admin.firestore.Timestamp.fromMillis(Date.now() + 3_600_000), ...over,
});
const read = async (id: string) => (await h.fake.db.collection(COL.tick_queue).doc(id).get()).data();
const ANSWER = { ok: true, content: [{ type: 'tool_use', name: 'report_insights', input: { insights: [] } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 }, correlationId: 'c' };
const lensDown = () => h.lensCall.mockImplementation(async () => { throw new Error('lens call not ok: {"type":"transport"}'); });

beforeEach(() => { h.fake = makeFakeFirestore(); h.lensCall.mockReset(); });

describe('a tick whose brain call fails', () => {
  it('keeps the item queued, with the reason, and tells the drain to stop', async () => {
    await item('i1');
    lensDown();
    const r = await runTickDispatch({ trigger: 'test' });
    expect(r).toMatchObject({ skipped: true, reason: 'brain_call_failed' });
    const doc = await read('i1');
    expect(doc).toMatchObject({ processed: false, attempts: 1, lastError: 'lens call not ok: {"type":"transport"}' });
    expect(doc.skipReason).toBeUndefined();
  });

  it('runs the item when the lens is back', async () => {
    await item('i1');
    lensDown();
    await runTickDispatch({ trigger: 'test' });
    await runTickDispatch({ trigger: 'test' });
    h.lensCall.mockReset();
    h.lensCall.mockResolvedValue(ANSWER);
    await runTickDispatch({ trigger: 'test' });
    expect(h.lensCall).toHaveBeenCalledTimes(1);
    expect(await read('i1')).toMatchObject({ processed: true, attempts: 2 });
    expect((await read('i1')).skipReason).toBeUndefined();
  });

  it('counts the retrying items on the tick log', async () => {
    await item('i1');
    lensDown();
    await runTickDispatch({ trigger: 'test' });
    const logs = await h.fake.db.collection(COL.ticks).get();
    expect(logs.docs[0].data()).toMatchObject({ itemsProcessed: 0, itemsDeferred: 1 });
  });

  it('lets the item\'s own expiry end the retries', async () => {
    await item('i1', { expiresAt: h.fake.admin.firestore.Timestamp.fromMillis(Date.now() - 1000), attempts: 7, lastError: 'x' });
    lensDown();
    await runTickDispatch({ trigger: 'test' });
    await vi.waitFor(async () => expect(await read('i1')).toMatchObject({ processed: true, skipReason: 'expired', lastError: 'x' }));
    expect(h.lensCall).not.toHaveBeenCalled();
  });

  it('keeps going for the other groups', async () => {
    await item('i1');
    await item('i2');
    h.lensCall.mockImplementationOnce(async () => { throw new Error('down'); }).mockResolvedValue(ANSWER);
    const r = await runTickDispatch({ trigger: 'test' });
    expect(r).toMatchObject({ insights: 1 });
    expect((await read('i1')).processed).toBe(false);
    expect((await read('i2')).processed).toBe(true);
  });
});

describe('settleFailedGroup', () => {
  it('retries only a failed brain call', async () => {
    await item('i1');
    expect(await settleFailedGroup(['i1'], new BrainCallFailed(new Error('lens down')))).toBe('retry');
    expect(await read('i1')).toMatchObject({ processed: false, attempts: 1, lastError: 'lens down' });
  });

  it('never retries a failure after the call: something may have gone out', async () => {
    await item('i1');
    expect(await settleFailedGroup(['i1'], new Error('deliver failed'))).toBe('skipped');
    expect(await read('i1')).toMatchObject({ processed: true, skipReason: 'dispatch_failed', lastError: 'deliver failed' });
  });
});

describe('the dispatcher source', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/brain/dispatcher.ts'), 'utf8');

  it('sends every brain call through the wrapper that marks it retryable', () => {
    expect(src.match(/lensCallRaw\(/g)).toHaveLength(1);
    expect(src).not.toMatch(/'rate_limit'/);
  });

  it('makes each brain call before the first delivery or write in its path', () => {
    for (const fn of ['dispatchItem', 'dispatchBatch', 'dispatchManual']) {
      const body = src.slice(src.indexOf(`async function ${fn}(`));
      const firstCall = body.search(/await lensCall\(/);
      const firstWrite = body.search(/await (deliver|recordLikelyPlace|saveInsight|writeInsight|queueBriefingItem)\b/);
      expect(firstCall, fn).toBeGreaterThan(-1);
      expect(firstCall, fn).toBeLessThan(firstWrite === -1 ? Infinity : firstWrite);
    }
  });
});
