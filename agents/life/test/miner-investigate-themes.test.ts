import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const llm = vi.fn();
const fake = vi.hoisted(() => ({ db: null as any }));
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

import { SETTINGS_DOC } from '../src/miner/budget';
import { investigate } from '../src/miner/investigate';
import { runInvestigations } from '../src/miner/investigate-phase';
import { saveInvestigation } from '../src/miner/record';
import { COL } from '../src/firestore/collections';
import type { Lead, LeadKind } from '../src/miner/leads';

const DEADLINE = () => Date.now() + 120_000;
const lead = (id: string, kind: LeadKind, signal: string, priority: number, investigate = true, summary = `${id} summary`): Lead =>
  ({ id, kind, priority, metric: id, signal, investigate, summary, facts: {} });
const finish = { ok: true, correlationId: 'c', usage: { input_tokens: 1000, output_tokens: 100 },
  content: [{ type: 'tool_use', id: 't1', name: 'finish', input: { finding: 'f', evidence: 'e', today: 't', confidence: 'medium', open_questions: 'none', ask_operator: null } }] };
const think = { ok: true, correlationId: 'c', usage: { input_tokens: 1000, output_tokens: 100 },
  content: [{ type: 'tool_use', id: 't0', name: 'get_life_events', input: {} }] };

beforeEach(() => {
  llm.mockReset();
  fake.db._store.clear();
});

describe('one investigator per theme under a cap (q4)', () => {
  it('a cap for exactly 3 theme-investigations runs exactly 3 investigate() calls, strongest themes first; the rest are overCap', async () => {
    await fake.db.collection(COL.settings).doc(SETTINGS_DOC).set({ investigatorDailyCapUsd: 0.45 });
    const leads = [
      lead('threshold:sleep-a', 'threshold', 'sleep', 14),
      lead('threshold:hrv-a', 'threshold', 'hrv', 13),
      lead('record:weight', 'record', 'body', 12),
      lead('record:steps', 'record', 'steps', 11),
      lead('outlook:rain', 'outlook', 'weather', 10),
      lead('notable:ai', 'notable', 'ai-usage', 9),
      lead('agenda:0', 'agenda', 'calendar', 3, false),
    ];
    llm.mockResolvedValue(finish);
    const { phase, investigations } = await runInvestigations('2026-11-18', leads, { deadlineMs: DEADLINE() });

    expect(llm).toHaveBeenCalledTimes(3);
    expect(phase.investigated).toEqual(['sleep', 'recovery', 'body']);
    expect(llm.mock.calls.map(c => c[0].substrate['grounding.theme']).sort()).toEqual(['body', 'recovery', 'sleep']);
    expect(investigations.map(i => i.theme).sort()).toEqual(['body', 'recovery', 'sleep']);
    expect([...phase.overCap].sort()).toEqual(['notable:ai', 'outlook:rain', 'record:steps']);
    expect(phase.overCap).not.toContain('agenda:0');
  });
});

describe('edge leads ride along in their theme (q5)', () => {
  it('an edge lead of the environment theme appears in that investigator\'s lead list, though its own investigate flag is false', async () => {
    const outlook = lead('outlook:Early dismissal', 'outlook', 'weather', 10);
    const edge = lead('edge:solar', 'edge', 'solar', 4, false, 'solar radiation 0.1 is at the end of range (bottom) for you (p1)');
    llm.mockResolvedValue(finish);
    await runInvestigations('2026-11-18', [outlook, edge], { deadlineMs: DEADLINE() });

    expect(edge.investigate).toBe(false);
    expect(llm).toHaveBeenCalledTimes(1);
    expect(llm.mock.calls[0][0].system).toContain('"id":"edge:solar"');
  });
});

describe('prior findings carried forward within 7 days (q6)', () => {
  const bodyLead = lead('record:weight', 'record', 'body', 12);
  const seeded = (date: string) => ({
    theme: 'body', date, costUsd: 0.1, durationMs: 1, error: undefined, model: 'm', version: 'v', turns: [], usage: { input_tokens: 1, output_tokens: 1, calls: 1 },
    lead: { id: 'theme:body' }, retries: 0, priorFindingDate: null,
    finding: { finding: 'Weight has been drifting down about 1 lb a week', evidence: '5 lb over 3 weeks, the same direction each week', today: 'nothing today', confidence: 'medium', open_questions: 'whether it plateaus after the holidays', ask_operator: null },
  });

  it('an investigation 3 days after a saved finding carries that finding into its prompt and records which one it started from', async () => {
    await saveInvestigation('2026-11-12', 'theme:body', seeded('2026-11-12'));
    llm.mockResolvedValue(finish);
    await runInvestigations('2026-11-15', [bodyLead], { deadlineMs: DEADLINE() });

    const sys = llm.mock.calls[0][0].system;
    expect(sys).toContain('PRIOR FINDING for this theme, from 2026-11-12');
    expect(sys).toContain('Weight has been drifting down about 1 lb a week');
    expect(sys).toContain('5 lb over 3 weeks, the same direction each week');
    expect(sys).toContain('whether it plateaus after the holidays');

    const saved = fake.db._store.get(COL.morningBrief).get('2026-11-15').v3.investigations.data['theme:body'];
    expect(saved.priorFindingDate).toBe('2026-11-12');
  });

  it('an investigation 8 days after a saved finding does not carry it (the 7-day window excludes day 8)', async () => {
    await saveInvestigation('2026-11-07', 'theme:body', seeded('2026-11-07'));
    llm.mockResolvedValue(finish);
    await runInvestigations('2026-11-15', [bodyLead], { deadlineMs: DEADLINE() });

    expect(llm.mock.calls[0][0].system).not.toContain('PRIOR FINDING');
    expect(llm.mock.calls[0][0].substrate).not.toHaveProperty('grounding.prior_finding_date');
    const saved = fake.db._store.get(COL.morningBrief).get('2026-11-15').v3.investigations.data['theme:body'];
    expect(saved.priorFindingDate).toBeNull();
  });
});

describe('grounding keys stamped on every investigator call (q9)', () => {
  const bodyLead = lead('record:weight', 'record', 'body', 12);
  const prior = { theme: 'body', date: '2026-11-10', finding: 'Weight trending down', evidence: 'five lb in three weeks', open_questions: 'plateau?' };

  it('every call carries non-empty grounding.lead and grounding.theme', async () => {
    llm.mockResolvedValueOnce(think).mockResolvedValueOnce(finish);
    await investigate(bodyLead, { date: '2026-11-15', rows: [] });
    expect(llm).toHaveBeenCalledTimes(2);
    for (const c of llm.mock.calls) {
      expect(c[0].substrate['grounding.lead']).toBe('record:weight');
      expect(c[0].substrate['grounding.theme']).toBe('body');
    }
  });

  it('with opts.priorFinding set, every call carries grounding.prior_finding_date equal to that finding\'s date', async () => {
    llm.mockResolvedValueOnce(think).mockResolvedValueOnce(finish);
    const r = await investigate(bodyLead, { date: '2026-11-15', rows: [], priorFinding: prior });
    expect(llm).toHaveBeenCalledTimes(2);
    for (const c of llm.mock.calls) expect(c[0].substrate['grounding.prior_finding_date']).toBe('2026-11-10');
    expect(r.priorFindingDate).toBe('2026-11-10');
  });
});
