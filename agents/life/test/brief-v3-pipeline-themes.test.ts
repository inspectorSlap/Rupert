import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Gathered } from '../src/miner/gather';
import type { Lead } from '../src/miner/leads';
import type { Investigation } from '../src/miner/investigate';
import { writerSystem, type WriterInput } from '../src/miner/writer';
import { SETTINGS_DOC } from '../src/miner/budget';
import { COL } from '../src/firestore/collections';
import { leadKey } from '../src/miner/record';

const lens = vi.hoisted(() => ({ call: vi.fn() }));
const fake = vi.hoisted(() => ({ db: null as any }));
const found = vi.hoisted(() => ({ leads: [] as Lead[], gathered: null as unknown }));

vi.mock('../src/platform/lens-call', () => ({ lensCall: (...a: any[]) => (lens.call as any)(...a) }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  const f = makeFakeFirestore();
  fake.db = f.db;
  return { db: f.db, admin: f.admin };
});
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn(async () => null), series: vi.fn(async () => []), daily: vi.fn(async () => []) } }));
vi.mock('../src/firestore/db', () => ({ claimOperation: vi.fn(async () => true), clearPendingBriefing: vi.fn(async () => {}) }));
vi.mock('../src/brain/brief-delivery', () => ({ deliverBriefCard: vi.fn(async () => ({ delivered: true, reason: 'pushed' })) }));
vi.mock('../src/miner/gather', () => ({ gather: vi.fn(async () => found.gathered) }));
vi.mock('../src/miner/leads', async (importActual) => ({
  ...(await importActual<typeof import('../src/miner/leads')>()),
  loadSeries: vi.fn(async () => ({})),
  findLeads: vi.fn(() => found.leads),
}));

import { runBriefPipeline } from '../src/miner/pipeline';
import { replayFrom } from '../src/miner/replay';

const D = '2026-11-20';
const lead = (id: string, kind: Lead['kind'], signal: string, priority: number, investigate: boolean, summary: string): Lead =>
  ({ id, kind, priority, metric: id, signal, investigate, summary, facts: {} });

const LEADS: Lead[] = [
  lead('record:weight', 'record', 'body', 13, true, 'weight new low'),
  lead('threshold:rhr', 'threshold', 'heart-rate', 14, true, 'resting HR over limit'),
  lead('trend:hrv', 'trend', 'hrv', 8, true, 'HRV trending down'),
  lead('near:steps', 'near', 'steps', 12, true, 'steps near goal'),
  lead('agenda:2026-11-20:0', 'agenda', 'calendar', 3, false, 'Dentist at 9 AM'),
];

const gathered = {
  date: D, asOf: `${D}T10:00:00Z`, sleep: null, hrv: null, heart: null, recovery: null, steps: { yesterday: null, today: null }, body: null,
  scripts: [], notability: [], weather: null, calendar: null, work: null, workload: null, claudePlan: null, location: null, recentVisits: null, profile: null,
  lifeEvents: [], recentQuestions: [], analysis: [], solar: null, feeds: [], overnight: { items: [], clearIds: [] }, errors: [],
} as unknown as Gathered;

const finish = { ok: true, correlationId: 'c', usage: { input_tokens: 1000, output_tokens: 100 },
  content: [{ type: 'tool_use', id: 't1', name: 'finish', input: { finding: 'a finding', evidence: 'e', today: 't', confidence: 'medium', open_questions: 'none' } }] };
const card = { ok: true, correlationId: 'w', usage: { input_tokens: 1000, output_tokens: 100 },
  content: [{ type: 'tool_use', id: 'w1', name: 'write_card', input: { opening_line: 'Headline.', body_markdown: 'Body.', questions: [] } }] };

const investigatorCalls = () => lens.call.mock.calls.filter(c => c[0] === 'life.insight-miner-v1');
const writerSystemPrompt = (): string => (lens.call.mock.calls.find(c => c[0] === 'life.morning-brief-v3')![1] as any).system;
const section = (prompt: string, from: string, to: string) => {
  const start = prompt.indexOf(from);
  return prompt.slice(start, prompt.indexOf(to, start));
};

beforeEach(() => {
  fake.db._store.clear();
  found.leads = LEADS.map(l => ({ ...l }));
  found.gathered = gathered;
  lens.call.mockReset();
  lens.call.mockImplementation(async (surface: string) => (surface === 'life.morning-brief-v3' ? card : finish));
});

describe('investigate phase through the pipeline', () => {
  it('runs the strongest themes the cap covers, grouped per theme; the rest are over-cap leads for the writer', async () => {
    await fake.db.collection(COL.settings).doc(SETTINGS_DOC).set({ investigatorDailyCapUsd: 0.3 });
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000, runMode: 'eval', deliver: false });

    const phase = (await fake.db.collection(COL.morningBrief).doc(D).get()).get('v3.investigate').data;
    expect(phase.investigated).toEqual(['recovery', 'body']);
    expect(phase.investigatedLeadIds).toEqual({ recovery: ['threshold:rhr', 'trend:hrv'], body: ['record:weight'] });
    expect(phase.overCap).toEqual(['near:steps']);

    expect(investigatorCalls().map(c => c[1].substrate['grounding.theme']).sort()).toEqual(['body', 'recovery']);
    expect(r.card.openingLine).toBe('Headline.');
  });

  it('the writer sees the theme of each investigation, and of each over-cap lead, but never an agenda lead as over-cap', async () => {
    await fake.db.collection(COL.settings).doc(SETTINGS_DOC).set({ investigatorDailyCapUsd: 0.3 });
    await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000, runMode: 'eval', deliver: false });

    const prompt = writerSystemPrompt();
    expect(prompt).toMatch(/### 1\. \[theme: recovery\] \[threshold\] resting HR over limit/);
    expect(prompt).toMatch(/### 2\. \[theme: body\] \[record\] weight new low/);
    expect(section(prompt, 'NOT INVESTIGATED TODAY', 'QUESTIONS ALREADY ASKED')).toMatch(/\[theme: physical-exertion\] \[near\] steps near goal/);
    expect(section(prompt, 'NOT INVESTIGATED TODAY', 'QUESTIONS ALREADY ASKED')).not.toMatch(/Dentist/);
    expect(section(prompt, 'STATED DIRECTLY', 'NOT INVESTIGATED TODAY')).toMatch(/Dentist at 9 AM/);
  });
});

describe('replay', () => {
  const savedInvestigation = (theme: string, finding: string): Investigation => ({
    version: 'v', date: D, lead: { id: `theme:${theme}`, kind: 'threshold', priority: 1, metric: theme, signal: theme, investigate: true, summary: `${theme} summary`, facts: { theme } } as Lead,
    model: 'm', durationMs: 0, finding: { finding }, turns: [], usage: { input_tokens: 0, output_tokens: 0, calls: 1 }, costUsd: 0.1, retries: 0, theme, priorFindingDate: null,
  });
  const saveV3 = async (investigations: Record<string, Investigation>) => {
    await fake.db.collection(COL.morningBrief).doc(D).set({ date: D, v3: {
      gather: { ok: true, data: gathered, error: null },
      leads: { ok: true, data: LEADS, error: null },
      investigations: { data: investigations },
    } }, { merge: true });
  };

  it('from investigate, re-running one lead: regroups into themes and reuses the finished recovery investigation', async () => {
    await saveV3({ [leadKey('theme:recovery')]: savedInvestigation('recovery', 'saved recovery finding') });
    const r = await replayFrom(D, 'investigate', { leads: ['record:weight'], deadlineMs: Date.now() + 500_000 });

    expect(r.usedSaved).toEqual(['gather', 'leads']);
    expect(investigatorCalls().map(c => c[1].substrate['grounding.theme']).sort()).toEqual(['body', 'physical-exertion']);
    expect(r.investigations.map(i => i.theme).sort()).toEqual(['body', 'physical-exertion', 'recovery']);
    expect(r.investigations.find(i => i.theme === 'recovery')!.finding).toEqual({ finding: 'saved recovery finding' });
    expect(r.leads.map(l => l.id)).toEqual(LEADS.map(l => l.id));
  });

  it('from write: the saved theme-keyed investigations go to the writer as they are, with no investigator run', async () => {
    await saveV3({ [leadKey('theme:recovery')]: savedInvestigation('recovery', 'saved recovery finding') });
    const r = await replayFrom(D, 'write', { deadlineMs: Date.now() + 500_000 });

    expect(investigatorCalls()).toEqual([]);
    expect(r.investigations).toHaveLength(1);
    expect(writerSystemPrompt()).toMatch(/### 1\. \[theme: recovery\] \[threshold\] recovery summary/);
  });
});

describe('writer prompt: agenda leads are stated, never over-cap', () => {
  it('an agenda lead appears under STATED DIRECTLY and not under NOT INVESTIGATED TODAY', () => {
    const agenda = LEADS[4];
    const near = LEADS[3];
    const w: WriterInput = { gathered, leads: [agenda, near], investigations: [], overCap: [near], partial: [], failures: [] };
    const prompt = writerSystem(w);
    expect(section(prompt, 'STATED DIRECTLY', 'NOT INVESTIGATED TODAY')).toMatch(/- \[agenda\] Dentist at 9 AM/);
    expect(section(prompt, 'NOT INVESTIGATED TODAY', 'QUESTIONS ALREADY ASKED')).not.toMatch(/Dentist/);
  });
});
