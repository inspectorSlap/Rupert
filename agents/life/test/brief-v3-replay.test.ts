import { describe, it, expect, vi, beforeEach } from 'vitest';

const RV_SAVED = { date: '2026-10-12', places: [{ place: 'Saved Diner', label: 'Saved Diner', confidence: 'confirmed', visitsThisWeek: 1, dwellMinThisWeek: 20, visitsPriorDays: 3 }], unnamed: [] };
const RV_FRESH = { date: '2026-10-12', places: [{ place: 'Fresh Diner', label: 'Fresh Diner?', confidence: 'likely', visitsThisWeek: 2, dwellMinThisWeek: 35, visitsPriorDays: 0 }], unnamed: [] };
const saved: any = {
  gather: { ok: true, data: { date: '2026-10-12', errors: [], recentVisits: RV_SAVED } },
  leads: { ok: true, data: [{ id: 'record:weight', kind: 'record', investigate: true, priority: 13, summary: 'weight low', facts: {} }] },
  investigations: { data: { 'record:weight': { lead: { id: 'record:weight' }, finding: { finding: 'saved finding' } } } },
};
vi.mock('../src/firestore/admin', () => ({ db: { collection: () => ({ doc: () => ({ get: async () => ({ get: (p: string) => (p === 'v3' ? saved : undefined) }) }) }) }, admin: {} }));
const gather = vi.fn(async () => ({ date: '2026-10-12', errors: [], recentVisits: RV_FRESH }));
vi.mock('../src/miner/gather', () => ({ gather: (...a: any[]) => (gather as any)(...a) }));
vi.mock('../src/miner/leads', () => ({ findLeads: vi.fn(() => saved.leads.data), loadSeries: vi.fn(async () => ({})), dataGaps: vi.fn(() => []) }));
const runInvestigations = vi.fn(async () => ({ investigations: [{ lead: { id: 'record:weight' }, finding: { finding: 'fresh' } }], phase: { overCap: [], spentUsd: 0.2, spentBeforeUsd: 0.1 } }));
vi.mock('../src/miner/investigate-phase', () => ({ runInvestigations: (...a: any[]) => (runInvestigations as any)(...a) }));
const writeCard = vi.fn(async () => ({ card: { openingLine: 'x', body: 'y', questions: [], partial: [], failures: [], source: 'writer' }, costUsd: 0.05, correlationId: 'c' }));
vi.mock('../src/miner/writer', () => ({ writeCard: (...a: any[]) => (writeCard as any)(...a) }));

import { replayFrom } from '../src/miner/replay';
import { settings } from '../src/profile/settings';
beforeEach(() => vi.clearAllMocks());

describe('replay', () => {
  it('from write: the saved gather, leads and investigations — only the writer runs', async () => {
    const r = await replayFrom('2026-10-12', 'write', { deadlineMs: Date.now() + 500_000 });
    expect(r.usedSaved).toEqual(['gather', 'leads', 'investigations']);
    expect(gather).not.toHaveBeenCalled();
    expect(runInvestigations).not.toHaveBeenCalled();
    expect((writeCard.mock.calls[0] as any)[0].investigations[0].finding.finding).toBe('saved finding');
  });
  it('from investigate with --lead: re-runs only that investigator on the saved gather + leads', async () => {
    const r = await replayFrom('2026-10-12', 'investigate', { leads: ['record:weight'], deadlineMs: Date.now() + 500_000 });
    expect(r.usedSaved).toEqual(['gather', 'leads']);
    expect((runInvestigations.mock.calls[0] as any)[2].rerun).toEqual(['record:weight']);
    expect(r.costUsd).toBeCloseTo(0.15);
  });
  it('from gather: fresh reads, nothing saved used', async () => {
    const r = await replayFrom('2026-10-12', 'gather', { deadlineMs: Date.now() + 500_000 });
    expect(gather).toHaveBeenCalled();
    expect(r.usedSaved).toEqual([]);
  });
  it('a missing or failed saved phase says so', async () => {
    const keep = saved.gather; saved.gather = { ok: false, error: 'deadline exceeded', data: null };
    await expect(replayFrom('2026-10-12', 'write', { deadlineMs: Date.now() + 500_000 })).rejects.toThrow(/no saved gather .*it failed: deadline exceeded/);
    saved.gather = keep;
  });
});

describe('replay: recentVisits threads identically to a live run, at every replay-from point', () => {
  it('from write: reuses saved investigations, but still threads the SAVED gather\'s recentVisits into writeCard (gather + investigate never re-run)', async () => {
    await replayFrom('2026-10-12', 'write', { deadlineMs: Date.now() + 500_000 });
    expect(runInvestigations).not.toHaveBeenCalled();
    expect((writeCard.mock.calls[0] as any)[0].recentVisits).toEqual(RV_SAVED);
  });
  it('from investigate: threads the SAVED gather\'s recentVisits into BOTH runInvestigations and writeCard', async () => {
    await replayFrom('2026-10-12', 'investigate', { leads: ['record:weight'], deadlineMs: Date.now() + 500_000 });
    expect((runInvestigations.mock.calls[0] as any)[2].recentVisits).toEqual(RV_SAVED);
    expect((writeCard.mock.calls[0] as any)[0].recentVisits).toEqual(RV_SAVED);
  });
  it('from leads: still reads the saved gather (leads alone are rebuilt), so recentVisits is still the SAVED one, threaded to both phases', async () => {
    await replayFrom('2026-10-12', 'leads', { deadlineMs: Date.now() + 500_000 });
    expect((runInvestigations.mock.calls[0] as any)[2].recentVisits).toEqual(RV_SAVED);
    expect((writeCard.mock.calls[0] as any)[0].recentVisits).toEqual(RV_SAVED);
  });
  it('from gather: a fresh gather() read, so recentVisits is the FRESH value — not the stale saved one — threaded to both phases', async () => {
    await replayFrom('2026-10-12', 'gather', { deadlineMs: Date.now() + 500_000 });
    expect(gather).toHaveBeenCalled();
    expect((runInvestigations.mock.calls[0] as any)[2].recentVisits).toEqual(RV_FRESH);
    expect((writeCard.mock.calls[0] as any)[0].recentVisits).toEqual(RV_FRESH);
    expect((runInvestigations.mock.calls[0] as any)[2].recentVisits).not.toEqual(RV_SAVED);
  });
  it('boundary: a null recentVisits on the saved gather threads as null, never silently upgraded to an empty structure', async () => {
    const keep = saved.gather; saved.gather = { ok: true, data: { date: '2026-10-12', errors: [], recentVisits: null } };
    await replayFrom('2026-10-12', 'write', { deadlineMs: Date.now() + 500_000 });
    expect((writeCard.mock.calls[0] as any)[0].recentVisits).toBeNull();
    saved.gather = keep;
  });
});

describe('replay of a card saved before the move, when the installation kept the child\'s day under its own name', () => {
  const day = { source: 'otto', revision: 3, items: [{ id: 'soccer', label: 'Soccer' }], reminders: [], fixtures: [] };
  const replayed = async (household: unknown, childKey: string) => {
    const keep = saved.gather, name = settings.childKey;
    saved.gather = { ok: true, data: { date: '2026-10-12', errors: [], recentVisits: null, household } };
    (settings as any).childKey = childKey;
    try { await replayFrom('2026-10-12', 'write', { deadlineMs: Date.now() + 500_000 }); } finally { saved.gather = keep; (settings as any).childKey = name; }
    return (writeCard.mock.calls[0] as any)[0].gathered.household;
  };
  it('the writer gets both days under the name it reads', async () => {
    const h = await replayed({ today: { date: '2026-10-12', fixtureMember: day, changes: [] }, tomorrow: { date: '2026-10-13', fixtureMember: day, changes: [] }, past: [], notes: [], pastShown: false }, 'fixtureMember');
    expect(h.today).toEqual({ date: '2026-10-12', child: day, changes: [] });
    expect(h.tomorrow).toEqual({ date: '2026-10-13', child: day, changes: [] });
  });
  it('a card saved since the move, a missing day and no household all pass through as they are', async () => {
    const now = { today: { date: '2026-10-12', child: day, changes: [] }, tomorrow: null, past: [], notes: [], pastShown: false };
    expect(await replayed(now, 'fixtureMember')).toEqual(now);
    vi.clearAllMocks();
    expect(await replayed(null, 'fixtureMember')).toBeNull();
  });
});
