import { describe, it, expect, vi, beforeEach } from 'vitest';

const llm = vi.fn();
const findRecentThemeFindingMock = vi.fn(async () => null as any);
const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/platform/lens-mediated-llm', () => ({ lensMediatedLLM: (...a: any[]) => llm(...a) }));
vi.mock('../src/platform/lens-call', () => ({ lensCall: (_surface: string, req: any) => llm(req) }));
vi.mock('../src/platform/sandbox-client', () => ({ runInlinePython: vi.fn() }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore: make } = await import('./helpers/fake-firestore');
  const f = make();
  fake.db = f.db;
  return { db: f.db, admin: f.admin };
});
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn(async () => null), series: vi.fn(async () => []), daily: vi.fn(async () => []) } }));
vi.mock('../src/profile/operator', () => ({ getOperatorProfile: vi.fn(async () => ({})), formatProfile: () => '(profile)' }));
vi.mock('../src/miner/record', async (importActual) => {
  const actual = await importActual<typeof import('../src/miner/record')>();
  return { ...actual, findRecentThemeFinding: (...a: any[]) => findRecentThemeFindingMock(...a) };
});

import { costUsd, parseCap, planInvestigations, Budget, DEFAULT_CAP_USD, SETTINGS_DOC } from '../src/miner/budget';
import { investigate, investigatorSystem, LLM_RETRIES, RETRY_WAIT_MS } from '../src/miner/investigate';
import { runInvestigations } from '../src/miner/investigate-phase';
import { COL } from '../src/firestore/collections';

const lead: any = { id: 'record:weight', kind: 'record', priority: 13, metric: 'weight', signal: 'body', investigate: true, summary: 'weight new low', facts: {} };
const finish = { ok: true, correlationId: 'c', usage: { input_tokens: 100_000, output_tokens: 2_000 },
  content: [{ type: 'tool_use', id: 't1', name: 'finish', input: { finding: 'f', evidence: 'e', today: 't', confidence: 'medium', open_questions: 'none' } }] };
const think = { ok: true, correlationId: 'c', usage: { input_tokens: 100_000, output_tokens: 2_000 },
  content: [{ type: 'tool_use', id: 't0', name: 'get_life_events', input: {} }] };
const fail = { ok: false, lensError: 'fetch failed', content: [], usage: { input_tokens: 0, output_tokens: 0 } };

beforeEach(() => {
  llm.mockReset();
  findRecentThemeFindingMock.mockReset();
  findRecentThemeFindingMock.mockImplementation(async () => null);
  fake.db._store.clear();
});

describe('cost + cap', () => {
  it('prices Opus 5.5 at $4 in / $20 out / $0.20 cache-read per million', () => {
    expect(costUsd({ input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6 })).toBeCloseTo(24.2);
  });
  it('the default cap is Operator\'s suggested $1 until he sets one', () => expect(DEFAULT_CAP_USD).toBe(1));
  it('accepts $0–$20, rejects the rest', () => {
    expect(parseCap('$1.50')).toBe(1.5); expect(parseCap(0)).toBe(0);
    expect(() => parseCap(25)).toThrow(/between \$0 and \$20/); expect(() => parseCap('lots')).toThrow();
  });
  it('strongest leads first, as many as the budget covers; the rest go to the writer', () => {
    const leads = [{ id: 'a', priority: 1 }, { id: 'b', priority: 9 }, { id: 'c', priority: 5 }];
    const p = planInvestigations(leads, 0.30, 0.15);
    expect(p.run.map(l => l.id)).toEqual(['b', 'c']);
    expect(p.overCap.map(l => l.id)).toEqual(['a']);
    expect(planInvestigations(leads, 0, 0.15).run).toEqual([]);
  });
  it('strongest THEME groups first, as many as the budget covers; the rest go to the writer', () => {
    const groups = [{ theme: 'sleep', leads: [], priority: 1 }, { theme: 'recovery', leads: [], priority: 9 }, { theme: 'body', leads: [], priority: 5 }];
    const p = planInvestigations(groups, 0.30, 0.15);
    expect(p.run.map(g => g.theme)).toEqual(['recovery', 'body']);
    expect(p.overCap.map(g => g.theme)).toEqual(['sleep']);
    expect(planInvestigations(groups, 0, 0.15).run).toEqual([]);
  });
});

describe('investigator', () => {
  beforeEach(() => llm.mockReset());
  it('retries a failed turn, then carries on', async () => {
    llm.mockResolvedValueOnce(fail).mockResolvedValueOnce(finish);
    const waits: number[] = [];
    const r = await investigate(lead, { date: '2026-10-12', rows: [], sleep: async ms => { waits.push(ms); } });
    expect(waits).toEqual([RETRY_WAIT_MS[0]]);
    expect(r.retries).toBe(1);
    expect(r.finding).toBeTruthy();
    expect(r.error).toBeUndefined();
  });
  it(`fails with the reason after ${LLM_RETRIES} retries`, async () => {
    llm.mockResolvedValue(fail);
    const waits: number[] = [];
    const r = await investigate(lead, { date: '2026-10-12', rows: [], sleep: async ms => { waits.push(ms); } });
    expect(waits).toEqual(RETRY_WAIT_MS.slice(0, LLM_RETRIES));
    expect(r.error).toMatch(/fetch failed \(after 2 retries\)/);
    expect(r.finding).toBeNull();
  });
  it('tracks its cost into the shared budget', async () => {
    llm.mockResolvedValueOnce(finish);
    const b = new Budget(1);
    const r = await investigate(lead, { date: '2026-10-12', rows: [], budget: b });
    expect(r.costUsd).toBeCloseTo(0.44);
    expect(b.spentUsd).toBeCloseTo(0.44);
  });
  it('when the day\'s budget is spent, it is told to finish with what it has', async () => {
    const seen: string[] = [];
    llm.mockImplementationOnce(async () => think).mockImplementationOnce(async (req: any) => { seen.push(JSON.stringify(req.messages)); return finish; });
    const b = new Budget(0.3);   // the first turn ($0.44) spends it
    const r = await investigate(lead, { date: '2026-10-12', rows: [], budget: b });
    expect(r.stoppedBy).toBe('budget');
    const msgs = JSON.parse(seen[0]);
    expect(JSON.stringify(msgs[msgs.length - 1])).toMatch(/budget is spent/);
    expect(msgs.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);   // no two user turns in a row
    expect(r.finding).toBeTruthy();
  });
  it('near the deadline, it wraps up and shrinks its timeout to fit', async () => {
    llm.mockResolvedValueOnce(finish);
    const r = await investigate(lead, { date: '2026-10-12', rows: [], deadlineMs: Date.now() + 60_000 });
    expect(r.stoppedBy).toBe('deadline');
    expect(llm.mock.calls[0][0].timeoutMs).toBeLessThanOrEqual(55_000);
  });
  it('called with a plain single Lead (compose.ts\'s shape), still returns one Investigation as before', async () => {
    llm.mockResolvedValueOnce(finish);
    const r = await investigate(lead, { date: '2026-10-12', rows: [] });
    expect(r).toMatchObject({ version: expect.any(String), date: '2026-10-12', lead, finding: { finding: 'f', evidence: 'e' } });
    expect(r.error).toBeUndefined();
    expect(llm).toHaveBeenCalledTimes(1);
  });
  it('stamps grounding.lead and grounding.theme on every lensCall', async () => {
    llm.mockResolvedValueOnce(finish);
    await investigate(lead, { date: '2026-10-12', rows: [] });
    const substrate = llm.mock.calls[0][0].substrate;
    expect(substrate['grounding.lead']).toBe(lead.id);
    expect(substrate['grounding.theme']).toBe('body'); // lead.signal 'body' -> theme 'body' (leads.ts themeOf)
  });
});

describe('theme grouping (R5)', () => {
  const leadFor = (id: string, signal: string, priority: number): any =>
    ({ id, kind: 'record', priority, metric: id, signal, investigate: true, summary: `${id} summary`, facts: {} });

  it('runs exactly one investigate() call per theme (not per lead), and overCaps the rest by theme', async () => {
    await fake.db.collection(COL.settings).doc(SETTINGS_DOC).set({ investigatorDailyCapUsd: 0.30 });
    const leads = [
      leadFor('sleep:a', 'sleep', 14), leadFor('sleep:b', 'sleep', 12),  // theme sleep, strength 14 (2 leads)
      leadFor('recovery:a', 'hrv', 13),                                   // theme recovery, strength 13
      leadFor('body:a', 'body', 9),                                      // theme body, strength 9
      leadFor('exertion:a', 'steps', 8),                                  // theme physical-exertion, strength 8
    ];
    llm.mockResolvedValue(finish);
    const { phase } = await runInvestigations('2026-11-18', leads, { deadlineMs: Date.now() + 120_000 });

    expect(llm).toHaveBeenCalledTimes(2);   // one call per theme group, not one per lead (3 leads across the 2 run themes)
    expect(phase.investigated).toEqual(['sleep', 'recovery']);           // strongest group first
    expect(phase.investigatedLeadIds.sleep).toEqual(['sleep:a', 'sleep:b']);
    expect(phase.investigatedLeadIds.recovery).toEqual(['recovery:a']);
    expect(phase.overCap.sort()).toEqual(['body:a', 'exertion:a'].sort());

    const sleepCall = llm.mock.calls.find(c => c[0].substrate['grounding.theme'] === 'sleep')![0];
    expect(sleepCall.system).toContain('sleep:a summary');
    expect(sleepCall.system).toContain('sleep:b summary');
  });
});

describe('prior findings (R8, R9)', () => {
  const priorFinding = { theme: 'body', date: '2026-11-10', finding: 'Weight has been trending down steadily', evidence: '5 lbs over 3 weeks, consistent', open_questions: 'whether it plateaus' };

  it('investigatorSystem shows a recent prior finding, with an instruction to say what changed', () => {
    const sys = investigatorSystem(lead, '2026-11-15', { profile: '', lifeEvents: '', priorFinding });
    expect(sys).toContain('Weight has been trending down steadily');
    expect(sys).toContain('5 lbs over 3 weeks, consistent');
    expect(sys).toContain('whether it plateaus');
    expect(sys).toMatch(/what has changed/i);
    expect(sys).toMatch(/still holds/i);
    expect(sys).toMatch(/open questions alive|carry.*forward/i);
  });

  it('investigatorSystem has no prior-finding block when none is given', () => {
    const sys = investigatorSystem(lead, '2026-11-15', { profile: '', lifeEvents: '' });
    expect(sys).not.toMatch(/PRIOR FINDING/);
  });
  it('investigate() asks findRecentThemeFinding(date, theme) alone to decide, and shows nothing when it returns null', async () => {
    findRecentThemeFindingMock.mockResolvedValue(null);   // simulates "8+ days old or absent"
    llm.mockResolvedValueOnce(finish);
    const r = await investigate(lead, { date: '2026-11-15', rows: [] });
    expect(findRecentThemeFindingMock).toHaveBeenCalledWith('2026-11-15', 'body');
    expect(findRecentThemeFindingMock).toHaveBeenCalledTimes(1);
    expect(llm.mock.calls[0][0].system).not.toMatch(/PRIOR FINDING/);
    expect(r.theme).toBe('body');
  });

  it('stamps grounding.prior_finding_date on the substrate only when opts.priorFinding is set', async () => {
    llm.mockResolvedValueOnce(finish);
    const withPrior = await investigate(lead, { date: '2026-11-15', rows: [], priorFinding });
    expect(llm.mock.calls[0][0].substrate['grounding.prior_finding_date']).toBe('2026-11-10');
    expect(withPrior.priorFindingDate).toBe('2026-11-10');

    llm.mockReset(); llm.mockResolvedValueOnce(finish);
    findRecentThemeFindingMock.mockResolvedValue(null);
    const withoutPrior = await investigate(lead, { date: '2026-11-15', rows: [] });
    expect(llm.mock.calls[0][0].substrate).not.toHaveProperty('grounding.prior_finding_date');
    expect(withoutPrior.priorFindingDate).toBeNull();
  });
});
