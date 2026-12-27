/**
 * Otto on the Swarm Exchange, sending: the AGENT_STATUS_SUMMARY payload (the shape Life ingests:
 * exchange/emitter.ts AgentStatusSummaryPayload), the post, and the lens probe. The exchange records
 * the hop on the lens itself.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './helpers/fake-firestore';
import { emitOttoStatus, ottoComponents, statusSummary, worst, OTTO_SOURCE_AGENT, PERIOD_MIN, type EmitDeps } from '../src/exchange/status';
import { postCommand, EXCHANGE_URL } from '../src/exchange/client';
import { probeLens } from '../src/swarm/lens-call';
import { STALE_HEARTBEAT_MS } from '../src/services/schedules';
import { HEARTBEAT_INTERVAL_MS } from '../../kiosk/src/lib/heartbeat';

const NOW = Date.parse('2026-11-09T14:00:00.000Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const LENS_OK = { ok: true, detail: 'contract lv-1' };

/** Every field Life's AgentStatusSummaryPayload requires. */
const REQUIRED = ['sourceAgent', 'sequenceNumber', 'periodStart', 'periodEnd', 'health', 'autoActionsCount', 'pendingItemsCount',
  'recentEscalationCandidates', 'recentQualityFailures', 'budgetBurnPct', 'generatedAt'];

describe('components (what Otto measures itself)', () => {
  it('all green: kiosk checked in, scheduler ran, lens reachable', () => {
    const cs = ottoComponents({ kioskHeartbeatAt: minsAgo(1), schedulerAt: minsAgo(1), lens: LENS_OK }, NOW);
    expect(cs.map((c) => [c.id, c.category, c.status])).toEqual([
      ['kiosk', 'service', 'green'], ['scheduler', 'service', 'green'], ['lens', 'connection', 'green'],
    ]);
    for (const c of cs) expect(c).toMatchObject({ checkedAt: new Date(NOW).toISOString(), detail: expect.any(String) });
    expect(worst(cs)).toBe('green');
  });

  it('the kiosk is red past the 3-minute offline rule evaluateSchedules uses', () => {
    const [kiosk] = ottoComponents({ kioskHeartbeatAt: minsAgo(4), schedulerAt: minsAgo(1), lens: LENS_OK }, NOW);
    expect(kiosk).toMatchObject({ status: 'red', detail: expect.stringContaining('offline') });
  });

  it('the scheduler is red when its watermark stops moving', () => {
    const [, scheduler] = ottoComponents({ kioskHeartbeatAt: minsAgo(1), schedulerAt: minsAgo(6), lens: LENS_OK }, NOW);
    expect(scheduler.status).toBe('red');
  });

  it('the lens is red when Otto can\'t read the contract', () => {
    const [, , lens] = ottoComponents({ kioskHeartbeatAt: minsAgo(1), schedulerAt: minsAgo(1), lens: { ok: false, detail: 'lens contract read: 503' } }, NOW);
    expect(lens).toMatchObject({ status: 'red', detail: expect.stringContaining('503') });
  });

  it('without a lens the row is Claude, and nothing says there is a lens', () => {
    const row = (ok: boolean, detail: string) => ottoComponents({ kioskHeartbeatAt: minsAgo(1), schedulerAt: minsAgo(1), lens: { ok, detail, direct: true } }, NOW)[2];
    expect(row(true, 'called directly, and answers')).toMatchObject({ id: 'claude', status: 'green', detail: 'Claude: called directly, and answers' });
    expect(row(false, '401')).toMatchObject({ id: 'claude', status: 'red', detail: expect.stringContaining('401') });
  });

  it('no record is yellow (no data), not green', () => {
    const cs = ottoComponents({ kioskHeartbeatAt: null, schedulerAt: null, lens: LENS_OK }, NOW);
    expect(cs.slice(0, 2).map((c) => c.status)).toEqual(['yellow', 'yellow']);
    expect(worst(cs)).toBe('yellow');
  });

  it('the summary: rupert_otto, a 15-minute period, health = the worst component, the degraded ones as the reason', () => {
    const cs = ottoComponents({ kioskHeartbeatAt: minsAgo(30), schedulerAt: minsAgo(1), lens: LENS_OK }, NOW);
    const s = statusSummary(cs, NOW);
    expect(s).toMatchObject({ sourceAgent: 'rupert_otto', health: 'red', components: cs,
      autoActionsCount: 0, pendingItemsCount: 0, recentEscalationCandidates: 0, recentQualityFailures: 0, budgetBurnPct: 0 });
    expect(Date.parse(s.periodEnd) - Date.parse(s.periodStart)).toBe(PERIOD_MIN * 60_000);
    expect(s.healthReason).toContain('Kiosk: offline');
    expect(statusSummary(ottoComponents({ kioskHeartbeatAt: minsAgo(1), schedulerAt: minsAgo(1), lens: LENS_OK }, NOW), NOW).healthReason).toBeUndefined();
  });
});

describe('emitOttoStatus', () => {
  let deps: EmitDeps & { post: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    db.reset();
    db.docs.set('deviceState/kiosk', { lastHeartbeat: Timestamp.fromMillis(NOW - 60_000), online: true });
    db.docs.set('system/scheduler', { lastEvaluatedAt: Timestamp.fromMillis(NOW - 30_000) });
    deps = {
      db: db as any,
      probe: async () => LENS_OK,
      post: vi.fn(async () => ({ commandId: 'cmd-42', status: 'accepted' })),
    };
  });

  it('posts AGENT_STATUS_SUMMARY with the full payload Life ingests, as rupert_otto', async () => {
    await emitOttoStatus(deps, NOW);
    expect(deps.post).toHaveBeenCalledTimes(1);
    const [type, key, payload] = deps.post.mock.calls[0];
    expect(type).toBe('AGENT_STATUS_SUMMARY');
    expect(key).toBe('otto-status-1');
    for (const f of REQUIRED) expect(payload).toHaveProperty(f);
    expect(payload).toMatchObject({ sourceAgent: OTTO_SOURCE_AGENT, sequenceNumber: 1, health: 'green', generatedAt: new Date(NOW).toISOString() });
    expect(payload.sourceAgent).toBe('rupert_otto');   // Life's key; the exchange agentId stays rupert-otto
    expect(payload.parents).toEqual([{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }]);
    expect(payload.components.map((c: any) => c.id)).toEqual(['kiosk', 'scheduler', 'lens']);
    expect(payload.components.every((c: any) => c.status === 'green')).toBe(true);
  });

  it('numbers each summary from its own counter', async () => {
    await emitOttoStatus(deps, NOW);
    await emitOttoStatus(deps, NOW + 15 * 60_000);
    expect(deps.post.mock.calls.map((c: any[]) => [c[1], c[2].sequenceNumber])).toEqual([['otto-status-1', 1], ['otto-status-2', 2]]);
    expect(db.docs.get('system/emitterState')).toEqual({ agentStatusSummarySeq: 2 });
  });

  it('reads the kiosk\'s real check-in: a stale heartbeat goes red', async () => {
    db.docs.set('deviceState/kiosk', { lastHeartbeat: Timestamp.fromMillis(NOW - 20 * 60_000), online: false });
    await emitOttoStatus(deps, NOW);
    const payload = deps.post.mock.calls[0][2];
    expect(payload.health).toBe('red');
    expect(payload.components[0]).toMatchObject({ id: 'kiosk', status: 'red' });
  });

  it('a failed post throws', async () => {
    deps.post.mockRejectedValue(new Error('postCommand AGENT_STATUS_SUMMARY failed: HTTP 503'));
    await expect(emitOttoStatus(deps, NOW)).rejects.toThrow('503');
  });
});

describe('postCommand', () => {
  beforeEach(() => { process.env.SWARM_API_KEY = 'otto-se-key'; });
  afterEach(() => { delete process.env.SWARM_API_KEY; });

  it('posts with Otto\'s own key and the production run mode, and returns the exchange\'s answer', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ commandId: 'cmd-1', status: 'accepted' }), { status: 200 }));
    const r = await postCommand('AGENT_STATUS_SUMMARY', 'otto-status-1', { a: 1 }, { fetchFn: fetchFn as any });
    expect(r).toEqual({ commandId: 'cmd-1', status: 'accepted' });
    const [url, init] = fetchFn.mock.calls[0] as any[];
    expect(url).toBe(`${EXCHANGE_URL}/postCommand`);
    expect(url).toBe('https://exchange.example.invalid/postCommand');
    expect(init.headers).toMatchObject({ 'x-swarm-api-key': 'otto-se-key', 'x-rupert-run-mode': 'production' });
    expect(JSON.parse(init.body)).toEqual({ type: 'AGENT_STATUS_SUMMARY', idempotencyKey: 'otto-status-1', payload: { a: 1 } });
  });

  it('tries once more when the cold exchange drops the first call', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response('booting', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ commandId: 'cmd-2', status: 'accepted' }), { status: 200 }));
    const r = await postCommand('AGENT_STATUS_SUMMARY', 'k', {}, { fetchFn: fetchFn as any, retryDelayMs: 1 });
    expect(r.commandId).toBe('cmd-2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('throws with the status after the retry fails', async () => {
    const fetchFn = vi.fn(async () => new Response('nope', { status: 401 }));
    await expect(postCommand('AGENT_STATUS_SUMMARY', 'k', {}, { fetchFn: fetchFn as any, retryDelayMs: 1 })).rejects.toThrow('HTTP 401');
  });

  it('throws without its key, posting nothing', async () => {
    delete process.env.SWARM_API_KEY;
    const fetchFn = vi.fn();
    await expect(postCommand('AGENT_STATUS_SUMMARY', 'k', {}, { fetchFn: fetchFn as any })).rejects.toThrow('SWARM_API_KEY');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('probeLens', () => {
  beforeEach(() => { process.env.HOLONOGRAPH_AGENT_TOKEN = 'lens-token'; });
  afterEach(() => { delete process.env.HOLONOGRAPH_AGENT_TOKEN; vi.unstubAllGlobals(); });

  it('probeLens reports reachability without throwing', async () => {
    await expect(probeLens(async () => 'lv-1')).resolves.toEqual({ ok: true, detail: 'contract lv-1' });
    await expect(probeLens(async () => { throw new Error('lens contract read: 503'); })).resolves.toEqual({ ok: false, detail: 'lens contract read: 503' });
    delete process.env.HOLONOGRAPH_AGENT_TOKEN;
    await expect(probeLens(async () => 'lv-1')).resolves.toMatchObject({ ok: false });
  });
});

describe('the kiosk check-in keeps the kiosk component green', () => {
  it("the kiosk beats often enough that two missed beats still don't cross the stale line", () => {
    // kiosk/src/lib/heartbeat.ts is the only caller of the heartbeat callable; status.ts reads its stamp.
    expect(HEARTBEAT_INTERVAL_MS).toBeGreaterThan(0);
    expect(3 * HEARTBEAT_INTERVAL_MS).toBeLessThanOrEqual(STALE_HEARTBEAT_MS);
  });

  it('a kiosk that beat one interval ago reads green; one that missed past the stale line reads red', () => {
    const at = (ms: number) => new Date(NOW - ms).toISOString();
    const kiosk = (ms: number) => ottoComponents({ kioskHeartbeatAt: at(ms), schedulerAt: minsAgo(1), lens: LENS_OK }, NOW)[0]!;
    expect(kiosk(HEARTBEAT_INTERVAL_MS).status).toBe('green');
    expect(kiosk(2 * HEARTBEAT_INTERVAL_MS).status).toBe('green');
    expect(kiosk(STALE_HEARTBEAT_MS + 1).status).toBe('red');
  });
});
