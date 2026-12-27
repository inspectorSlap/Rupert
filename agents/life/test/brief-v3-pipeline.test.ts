import { describe, it, expect, vi, beforeEach } from 'vitest';

const store: Record<string, any> = {};
vi.mock('../src/firestore/admin', () => ({
  db: { collection: () => ({ doc: (id: string) => ({
    set: vi.fn(async (v: any) => { store[id] = { ...(store[id] ?? {}), ...v, meta: v.meta ?? store[id]?.meta, v3: { ...(store[id]?.v3 ?? {}), ...(v.v3 ?? {}) } }; }),
    get: vi.fn(async () => ({ get: (p: string) => p.split('.').reduce((o: any, k) => o?.[k], store[id]) })),
  }) }) },
  admin: {},
}));
const clearPendingBriefing = vi.fn(async () => {});
vi.mock('../src/firestore/db', () => ({ claimOperation: vi.fn(async () => true), clearPendingBriefing: (...a: any[]) => (clearPendingBriefing as any)(...a) }));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: vi.fn(async () => ({ value: { wakeConfirmedEnd: '2026-10-12T10:47:00Z' } })) } }));
const deliverBriefCard = vi.fn(async () => ({ delivered: true, reason: 'pushed' }));
vi.mock('../src/brain/brief-delivery', () => ({ deliverBriefCard: (...a: any[]) => (deliverBriefCard as any)(...a) }));
const gather = vi.fn();
vi.mock('../src/miner/gather', () => ({ gather: (...a: any[]) => gather(...a) }));
const loadSeries = vi.fn(async () => ({}));
vi.mock('../src/miner/leads', () => ({
  loadSeries: (...a: any[]) => (loadSeries as any)(...a),
  findLeads: vi.fn(() => [{ id: 'weather:today', kind: 'weather', priority: 2, investigate: false, summary: 'Now 57°F', facts: {} }]),
  dataGaps: vi.fn((g: any) => (g.errors ?? []).map((e: any) => `couldn't read ${e.input} (${e.error})`)),
}));
const runInvestigations = vi.fn(async () => ({ investigations: [], phase: { overCap: [] } }));
vi.mock('../src/miner/investigate-phase', () => ({ runInvestigations: (...a: any[]) => (runInvestigations as any)(...a) }));
const writeCard = vi.fn(async (w: any) => ({ card: { openingLine: 'Recovered; rain at pickup.', body: 'body', questions: [], partial: w.partial, failures: w.failures, source: 'writer' }, costUsd: 0.05, correlationId: 'c1' }));
vi.mock('../src/miner/writer', () => ({ writeCard: (...a: any[]) => (writeCard as any)(...a) }));

import { runBriefPipeline } from '../src/miner/pipeline';
import { claimOperation } from '../src/firestore/db';
import { flush } from '../src/platform/flush-context';

const D = '2026-10-12';
const g = { date: D, errors: [], overnight: { items: [{ id: 'b1', category: 'environment', message: 'Kp 6 at 2 AM', at: '' }], clearIds: ['b1', 'stale1'] } };
beforeEach(() => { for (const k of Object.keys(store)) delete store[k]; vi.clearAllMocks(); gather.mockResolvedValue(g); });

describe('brief v3 pipeline', () => {
  it('a normal morning: every phase recorded, the card on the hero record, pushed once with its opening line', async () => {
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(Object.keys(store[D].v3).sort()).toEqual(['deliver', 'gather', 'investigate', 'leads', 'write']);
    expect(store[D].meta).toMatchObject({ done: true, version: 'v3', openingLine: 'Recovered; rain at pickup.', body: 'body', eventAt: '2026-10-12T10:47:00Z' });
    expect(deliverBriefCard).toHaveBeenCalledWith(D, 'Recovered; rain at pickup.');
    expect(r.delivered).toBe(true);
  });
  it('gather fails → the card is still written, carrying the failure and its reason, and still delivered', async () => {
    gather.mockRejectedValueOnce(new Error('Firestore deadline exceeded'));
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(r.failures[0]).toMatch(/reading this morning's data failed: Firestore deadline exceeded/);
    expect(writeCard.mock.calls[0][0].failures[0]).toMatch(/Firestore deadline exceeded/);
    expect(store[D].v3.gather).toMatchObject({ ok: false, error: 'Firestore deadline exceeded' });
    expect(r.delivered).toBe(true);
  });
  it('the history read fails → leads without history, and the card says so', async () => {
    loadSeries.mockRejectedValueOnce(new Error('index missing'));
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(r.failures.join(' ')).toMatch(/history for records\/trends unavailable: index missing/);
    expect(store[D].v3.leads.ok).toBe(true);
  });
  it('the investigations blow up → the writer still runs, with the reason', async () => {
    runInvestigations.mockRejectedValueOnce(new Error('sandbox down'));
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(r.failures.join(' ')).toMatch(/the investigations failed: sandbox down/);
    expect(writeCard).toHaveBeenCalled();
  });
  it('investigators get the deadline minus the writer reserve', async () => {
    const deadline = Date.now() + 500_000;
    await runBriefPipeline(D, { deadlineMs: deadline });
    expect(runInvestigations.mock.calls[0][2].deadlineMs).toBe(deadline - 150_000);
  });
  it('overnight items held for the brief are cleared once the card is pushed (stale ones too)', async () => {
    await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(clearPendingBriefing).toHaveBeenCalledWith(['b1', 'stale1']);
  });
  it('… and left pending when the push did not land', async () => {
    deliverBriefCard.mockResolvedValueOnce({ delivered: false, reason: 'push not accepted' });
    await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(clearPendingBriefing).not.toHaveBeenCalled();
  });
  it('an eval run never pushes', async () => {
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000, runMode: 'eval' });
    expect(deliverBriefCard).not.toHaveBeenCalled();
    expect(clearPendingBriefing).not.toHaveBeenCalled();
    expect(r.deliverReason).toMatch(/eval/);
  });
  it('a day whose card already went out is never pushed again', async () => {
    vi.mocked(claimOperation).mockResolvedValueOnce(false);
    const r = await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(claimOperation).toHaveBeenCalledWith('morning-brief-compose-deliver', D);
    expect(deliverBriefCard).not.toHaveBeenCalled();
    expect(r).toMatchObject({ delivered: false, deliverReason: 'already claimed for this day' });
  });
  it('a run that must send nothing never pushes, nor uses up the day', async () => {
    await flush.run('quiet', () => runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 }));
    expect(claimOperation).not.toHaveBeenCalled();
    expect(deliverBriefCard).not.toHaveBeenCalled();
  });
});

describe('brief v3 pipeline: recentVisits threads from gather into both investigate and write', () => {
  it('runInvestigations and writeCard both receive the SAME recentVisits value gather() produced', async () => {
    const rv = { date: D, places: [{ place: 'Ridge Diner', label: 'Ridge Diner', confidence: 'confirmed', visitsThisWeek: 2, dwellMinThisWeek: 40, visitsPriorDays: 0 }], unnamed: [] };
    gather.mockResolvedValue({ ...g, recentVisits: rv });
    await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(runInvestigations.mock.calls[0][2].recentVisits).toEqual(rv);
    expect(writeCard.mock.calls[0][0].recentVisits).toEqual(rv);
    expect(runInvestigations.mock.calls[0][2].recentVisits).toBe(writeCard.mock.calls[0][0].recentVisits);
  });
  it('boundary: zero stops in the window — the empty structure threads through unchanged, not silently dropped to null', async () => {
    const rv = { date: D, places: [], unnamed: [] };
    gather.mockResolvedValue({ ...g, recentVisits: rv });
    await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(runInvestigations.mock.calls[0][2].recentVisits).toEqual(rv);
    expect(writeCard.mock.calls[0][0].recentVisits).toEqual(rv);
  });
  it('boundary: no location data at all — null threads identically to both phases (never papered over with an empty object)', async () => {
    gather.mockResolvedValue({ ...g, recentVisits: null });
    await runBriefPipeline(D, { deadlineMs: Date.now() + 500_000 });
    expect(runInvestigations.mock.calls[0][2].recentVisits).toBeNull();
    expect(writeCard.mock.calls[0][0].recentVisits).toBeNull();
  });
});
