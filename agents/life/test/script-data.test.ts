// Chat's run_script: the script gets the signals it declares, whatever chat passed. operator's screenshot of 2026-12-24:
// personal-baselines-v1 came back with n=0, because chat ran it with nothing.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ fetched: [] as any[], ran: [] as any[] }));
vi.mock('../src/platform/sandbox-client', () => ({
  approvedScript: async (id: string) => { if (id === 'gone') throw Error('Script inactive or missing exact release approval'); return { code: 'x', dataSources: { sleep: 120, hrv: 120 } }; },
  runScript: async (...args: any[]) => { calls.ran.push(args); return { ok: true, result: { summary: 'fine' }, durationMs: 1, logs: [] }; },
  runInlinePython: vi.fn(),
}));
vi.mock('../src/analysis/inputs', () => ({ fetchDataSources: async (s: any) => { calls.fetched.push(s); return { sleep: [{ date: '2026-12-24' }, { date: '2026-12-23' }], hrv: [] }; } }));

import { runScriptWithItsData } from '../src/analysis/runner';

const ORIGIN = { surface: 'life.chat-response-v1', turn: 't' };
beforeEach(() => { calls.fetched = []; calls.ran = []; });

describe('a saved script run from chat', () => {
  it('gets the data it declares, and the answer says how much there was', async () => {
    const out = await runScriptWithItsData('personal-baselines-v1', undefined, 60, ORIGIN);
    expect(calls.fetched).toEqual([{ sleep: 120, hrv: 120 }]);
    expect(calls.ran[0]).toEqual(['personal-baselines-v1', { sleep: [{ date: '2026-12-24' }, { date: '2026-12-23' }], hrv: [] }, 60, ORIGIN]);
    expect(out).toMatchObject({ ok: true, rowsRead: { sleep: 2, hrv: 0 } });
  });
  it('keeps extra inputs, but never a model\'s own version of a signal', async () => {
    await runScriptWithItsData('personal-baselines-v1', { minDays: 30, sleep: [{ made: 'up' }] }, 60, ORIGIN);
    expect(calls.ran[0][1]).toEqual({ minDays: 30, sleep: [{ date: '2026-12-24' }, { date: '2026-12-23' }], hrv: [] });
  });
  it('that is not released reads nothing and runs nothing', async () => {
    await expect(runScriptWithItsData('gone', {}, 60, ORIGIN)).rejects.toThrow('approval');
    expect([calls.fetched, calls.ran]).toEqual([[], []]);
  });
});
