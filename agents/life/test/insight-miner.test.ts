// The insight miner and the card's investigators, with a stub model and a stub sandbox: every call goes through the miner's
// intent, the table is preloaded, the tool budget holds, and a blind run hides labelled events.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { runMiner, minerSystem, MINER_INTENT } from '../src/miner/miner';
import type { MatrixRow } from '../src/analysis/feature-matrix';
import { investigate } from '../src/miner/investigate';
import { formatRecentVisits, type RecentVisits } from '../src/miner/recent-visits';
import { cap } from '../src/miner/writer';
import type { Lead } from '../src/miner/leads';

const lens = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../src/platform/lens-call', () => ({ lensCall: lens.call }));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn(async () => null), series: vi.fn(async () => []), daily: vi.fn(async () => []) } }));
vi.mock('../src/profile/operator', () => ({ getOperatorProfile: vi.fn(async () => ({})), formatProfile: () => '(profile)' }));

const matrix: MatrixRow[] = [
  { date: '2026-10-01', dow: 2, weekend: 0, era: 'ultrahuman', sleep_hrv_ms: 101, commits: 40 },
  { date: '2026-10-02', dow: 3, weekend: 0, era: 'ultrahuman', sleep_hrv_ms: 88, commits: 120 },
];
const reply = (blocks: any[]) => ({ ok: true, content: blocks, usage: { input_tokens: 10, output_tokens: 5 }, correlationId: 'c', model: 'm', surfaceId: 's', pathTaken: 'lens', durationMs: 1, keyUsed: 'personal' });
const tool = (id: string, name: string, input: any) => ({ type: 'tool_use', id, name, input });
const insight = { title: 'Late work → lower HRV', claim: 'x', domains: ['work', 'hrv'], kind: 'lagged-effect',
  evidence: { method: 'event study', n: '2', effect: '-13 ms', uncertainty: 'wide', code_turn: 1 }, robustness: 'r', confounders: 'c', refutation: 'f',
  prediction: { statement: 'p', horizon_days: 3, metric: 'sleep_hrv_ms' }, actionability: 'a', novelty: 'n', confidence: 'low' };

describe('runMiner loop', () => {
  it('routes every call through the miner intent, preloads df, records insights, finishes', async () => {
    const calls: any[] = []; const codes: string[] = [];
    const script = [[tool('a', 'run_python', { purpose: 'p', code: 'print(df.shape)' })], [tool('b', 'record_insight', insight)], [tool('c', 'finish', { summary: 'done' })]];
    const run = await runMiner({ asOf: '2026-10-02', matrix, includeLifeEvents: false,
      llm: (async (req: any) => { calls.push(req); return reply(script[calls.length - 1]); }) as any,
      python: (async (code: string) => { codes.push(code); return { ok: true, result: null, logs: ['(2, 57)'], durationMs: 1 }; }) as any });
    expect(calls.every(c => c.intent === MINER_INTENT)).toBe(true);
    expect(calls[0].substrate['grounding.as_of']).toBe('2026-10-02');
    expect(codes[0]).toContain('df = pd.DataFrame(_M["data"], columns=_M["columns"])');
    expect(codes[0]).toContain('print(df.shape)');
    expect(run.insights).toEqual([insight]);
    expect(run.stopReason).toBe('finished');
    expect(run.finishSummary).toBe('done');
  });
  it('enforces the tool budget', async () => {
    let n = 0; let ran = 0;
    const run = await runMiner({ asOf: '2026-10-02', matrix, includeLifeEvents: false, maxTurns: 2,
      llm: (async () => { n++; return reply(n < 4 ? [tool('t' + n, 'run_python', { purpose: 'p', code: 'x' })] : [tool('f', 'finish', { summary: 's' })]); }) as any,
      python: (async () => { ran++; return { ok: true, result: null, logs: ['ok'], durationMs: 1 }; }) as any });
    expect(ran).toBe(2);
    expect(run.turns[2].output).toMatch(/budget spent/);
  });
  it('the miner intent is registered and has no per-turn judge', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'aperture', 'intent-map.ts'), 'utf8');
    expect(src).toMatch(/'life-insight-miner':\s+'life\.insight-miner-v1'/);
    const contract = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'aperture', 'contract.template.json'), 'utf8'));
    expect(contract.surfaces.some((s: any) => s.id === 'life.insight-miner-v1')).toBe(true);
  });
});

describe('miner prompt', () => {
  const coverage = { sleep_hrv_ms: { n: 2, first: '2026-10-01', last: '2026-10-02' } } as any;
  it('carries the device-era rule', () => {
    expect(minerSystem({ asOf: '2026-10-02', coverage, rows: 2, maxTurns: 5, lifeEvents: [] })).toMatch(/never a change in Operator/);
  });
  it('a blind run hides labelled events', () => {
    const p = minerSystem({ asOf: '2026-10-02', coverage, rows: 2, maxTurns: 5, lifeEvents: null });
    expect(p).toMatch(/Hidden for this run/);
    expect(p).not.toMatch(/shoulder/);
  });
  it('shows labelled events when visible', () => {
    expect(minerSystem({ asOf: '2026-10-02', coverage, rows: 2, maxTurns: 5, lifeEvents: [{ kind: 'pain', label: 'shoulder pain', start: '2026-07-01', end: '2026-07-31' }] })).toMatch(/shoulder pain/);
  });
});

import { investigatorSystem } from '../src/miner/investigate';
import type { Lead } from '../src/miner/leads';
import type { RecentVisits } from '../src/miner/recent-visits';

const invLead: Lead = { id: 'record:weight', kind: 'record', priority: 13, metric: 'weight', signal: 'body', investigate: true, summary: 'weight record', facts: {} };

describe('investigatorSystem: the recent-visits block', () => {
  it('includes the recent-visits block text when gathered.recentVisits is present', () => {
    const rv: RecentVisits = { date: '2026-10-12',
      places: [{ place: 'Lakeview Diner', label: 'Lakeview Diner', confidence: 'confirmed', visitsThisWeek: 2, dwellMinThisWeek: 40, visitsPriorDays: 0 }],
      unnamed: [] };
    const p = investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: rv });
    expect(p).toMatch(/RECENT PLACES/);
    expect(p).toMatch(/Lakeview Diner \(confirmed\): 2 visits/);
    expect(p).toMatch(/0 in the 83 days before/);
  });

  it('degrades gracefully — no crash, states plainly there is no data — when recentVisits is null', () => {
    expect(() => investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: null })).not.toThrow();
    expect(investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: null })).toMatch(/RECENT PLACES: not available/);
  });

  it('degrades gracefully when recentVisits is empty (no places, no unnamed stops)', () => {
    const rv: RecentVisits = { date: '2026-10-12', places: [], unnamed: [] };
    expect(() => investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: rv })).not.toThrow();
    expect(investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: rv })).toMatch(/no stops this week/);
  });

  it('degrades gracefully when recentVisits is entirely omitted (no key in ctx at all)', () => {
    expect(() => investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '' })).not.toThrow();
    expect(investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '' })).toMatch(/RECENT PLACES: not available/);
  });

  it('boundary: a place name resolving to null surfaces as an unnamed stop line, never a crash', () => {
    const rv: RecentVisits = { date: '2026-10-12', places: [], unnamed: [{ arrived: '2026-10-12T15:00:00.000Z', dwellMin: 12 }] };
    expect(() => investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: rv })).not.toThrow();
    expect(investigatorSystem(invLead, '2026-10-12', { profile: '', lifeEvents: '', recentVisits: rv })).toMatch(/unnamed stop/);
  });
});

describe('runMiner resilience', () => {
  it('a thrown sandbox call becomes a tool error and the session continues', async () => {
    let n = 0; const waits: number[] = [];
    const run = await runMiner({ asOf: '2026-10-02', matrix, includeLifeEvents: false,
      llm: (async () => { n++; return reply(n === 1 ? [tool('a', 'run_python', { purpose: 'p', code: 'x' })] : [tool('f', 'finish', { summary: 's' })]); }) as any,
      python: (async () => { throw new Error('fetch failed'); }) as any, sleep: async ms => { waits.push(ms); } });
    expect(waits).toEqual([3000]);
    expect(run.stopReason).toBe('finished');
    expect(run.turns[0].output).toMatch(/sandbox unreachable/);
  });
  it('a thrown LLM call is retried once', async () => {
    let n = 0; const waits: number[] = [];
    const run = await runMiner({ asOf: '2026-10-02', matrix, includeLifeEvents: false,
      llm: (async () => { n++; if (n === 1) throw new Error('fetch failed'); return reply([tool('f', 'finish', { summary: 's' })]); }) as any,
      python: (async () => ({ ok: true, result: null, logs: [], durationMs: 0 })) as any, sleep: async ms => { waits.push(ms); } });
    expect(waits).toEqual([5000]);
    expect(run.stopReason).toBe('finished');
  });
});

describe('investigate: grounding.recent_visits rides every lensCall', () => {
  const lead = { id: 'record:weight', kind: 'record', priority: 13, metric: 'weight', signal: 'body', investigate: true, summary: 'weight new low', facts: {} } as unknown as Lead;
  const finish = { ok: true, correlationId: 'c', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: 't1', name: 'finish', input: { finding: 'f', evidence: 'e', today: 't', confidence: 'medium' } }] };
  const rv: RecentVisits = { date: '2026-10-12', unnamed: [],
    places: [{ place: 'Lakeview Diner', label: 'Lakeview Diner', confidence: 'confirmed', visitsThisWeek: 2, dwellMinThisWeek: 40, visitsPriorDays: 3 } as any] };
  // priorFinding: null skips the look for an earlier one, which reads the database.
  const opts = { date: '2026-10-12', rows: [{ date: '2026-10-12' }], priorFinding: null };

  beforeEach(() => { lens.call.mockReset(); lens.call.mockResolvedValue(finish); });

  it('stamps the capped formatRecentVisits text on the call', async () => {
    await investigate(lead, { ...opts, recentVisits: rv });
    expect(lens.call).toHaveBeenCalled();
    for (const [, req] of lens.call.mock.calls) expect(req.substrate['grounding.recent_visits']).toBe(cap(formatRecentVisits(rv), 1500));
    expect(lens.call.mock.calls[0][1].substrate['grounding.recent_visits']).toMatch(/Lakeview Diner \(confirmed\): 2 visits/);
  });

  it('still stamps the "not available" text when recentVisits is null or never supplied', async () => {
    await investigate(lead, { ...opts, recentVisits: null });
    await investigate(lead, { ...opts });
    for (const [, req] of lens.call.mock.calls) {
      expect(req.substrate).toHaveProperty('grounding.recent_visits');
      expect(req.substrate['grounding.recent_visits']).toMatch(/RECENT PLACES: not available/);
    }
  });

  it('caps a long block at 1500 characters with an ellipsis', async () => {
    const long: RecentVisits = { date: '2026-10-12', unnamed: [],
      places: Array.from({ length: 40 }, (_, n) => ({ place: `P${n}`, label: `${'Place'.repeat(12)} ${n}`, confidence: 'confirmed', visitsThisWeek: 1, dwellMinThisWeek: 5, visitsPriorDays: 0 }) as any) };
    await investigate(lead, { ...opts, recentVisits: long });
    const stamped: string = lens.call.mock.calls[0][1].substrate['grounding.recent_visits'];
    expect(stamped).toBe(formatRecentVisits(long).slice(0, 1500) + '…');
  });
});
