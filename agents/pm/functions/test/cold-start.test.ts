import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { activeLensVersion, describeLensFailure, forgetLensVersion, lensCall, LensStageError } from '../src/platform/lens-call';
import { coldMark, withColdTiming } from '../src/platform/cold-start';

const ok = () => new Response(JSON.stringify({ versionId: 'lens-v-9' }), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => { forgetLensVersion(); process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok'; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

describe('the lens version on a cold instance', () => {
  it('concurrent first calls share one contract read', async () => {
    const fetchImpl = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchImpl);
    const versions = await Promise.all([activeLensVersion('tok', 'production'), activeLensVersion('tok', 'production'), activeLensVersion('tok', 'production')]);
    expect(versions).toEqual(['lens-v-9', 'lens-v-9', 'lens-v-9']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a failed first read names the stage, so the alert can tell it from an outage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }));
    const err = await activeLensVersion('tok', 'production').catch((e) => e);
    expect(err).toBeInstanceOf(LensStageError);
    expect(err).toMatchObject({ stage: 'contract-read' });
    expect(err.message).toMatch(/aborted due to timeout/);
  });

  it('a failed later read keeps the version it has: the call goes ahead', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok()));
    await activeLensVersion('tok', 'production');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('slow'); }));
    await expect(activeLensVersion('tok', 'production')).resolves.toBe('lens-v-9');
    vi.useRealTimers();
  });

  it('a read that fails leaves the next call free to try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    await activeLensVersion('tok', 'production').catch(() => undefined);
    vi.stubGlobal('fetch', vi.fn(async () => ok()));
    await expect(activeLensVersion('tok', 'production')).resolves.toBe('lens-v-9');
  });
});

describe('a call the lens never answered', () => {
  it('is a dispatch failure, not a vendor error', async () => {
    class HolonographClient { messages = { create: async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); } }; }
    const err = await lensCall('pm.spam-filter-v1', {
      intent: 'spam-filter', system: 's', user: 'u', correlationId: 'c1', runMode: 'production', model: 'claude-haiku-5-5',
    }, {
      loadClient: async () => ({ HolonographClient }), activeLensVersion: async () => 'v', loadTypes: async () => ({}),
      plan: async () => ({ output: '', judges: [], subjectColumns: {} }), enqueueJudge: async () => undefined, storeRaw: async () => undefined,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(LensStageError);
    expect(err).toMatchObject({ stage: 'dispatch' });
  });
});

describe('the alert says what failed', () => {
  it('a contract read that timed out points at PM first, with the instance age', () => {
    const d = describeLensFailure(new LensStageError('contract-read', 30_000, new Error('aborted')));
    expect(d.title).toBe("PM LLM call failed — couldn't read the lens contract");
    expect(d.lead).toMatch(/30\.0 s, and the PM instance was \d+ s old/);
    expect(d.lead).toMatch(/check the lens's own logs/);
  });

  it('a call with no answer says so', () => {
    expect(describeLensFailure(new LensStageError('dispatch', 60_000, new Error('aborted'))).title).toBe("PM LLM call failed — the lens call didn't complete");
  });

  it('anything else keeps the outage wording', () => {
    expect(describeLensFailure(new Error('ECONNREFUSED')).title).toBe('PM LLM calls failing — lens unreachable');
  });
});

describe('cold start timing', () => {
  it('logs the first request on an instance once, with each stage', async () => {
    const logger = await import('firebase-functions/logger');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const handler = withColdTiming('t', async () => { coldMark('stage a'); return 1; });
    await handler();
    await handler();
    const calls = info.mock.calls.filter((c) => c[0] === 'cold start timing');
    expect(calls).toHaveLength(1);
    expect((calls[0]![1] as any).marks.map((m: string) => m.split('@')[0])).toEqual(expect.arrayContaining(['t start', 'stage a']));
    info.mockRestore();
  });
});
