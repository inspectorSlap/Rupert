import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/swarm/scheduler', () => ({
  handleSchedulingRequest: vi.fn(async () => {}),
  handleBookingConfirm:    vi.fn(async () => {}),
  handleTicketCreate:      vi.fn(async () => {}),
}));
vi.mock('../src/clickup/gateway', () => ({ handlePmClickUpQuery: vi.fn() }));
vi.mock('../src/firestore/db', () => ({ getDashboardData: vi.fn() }));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: vi.fn(async () => {}) }));
vi.mock('../src/skills/voice-reader', () => ({ invalidateVoiceCache: vi.fn() }));
vi.mock('../src/skills/narrative-reader', () => ({ invalidateNarrativeCache: vi.fn() }));

import { handleSwarmWebhook } from '../src/swarm/webhook';
import { handleSchedulingRequest } from '../src/swarm/scheduler';
import { handlePmClickUpQuery } from '../src/clickup/gateway';
import { getDashboardData } from '../src/firestore/db';
import { invalidateVoiceCache } from '../src/skills/voice-reader';
import { invalidateNarrativeCache } from '../src/skills/narrative-reader';
import { workAlertsLimit, skillIdOf } from '../src/swarm/se-commands';

const SECRET = 'test-webhook-secret';

function fakeRes() {
  const out: { status: number; body: any } = { status: 0, body: undefined };
  const res = {
    status(code: number) { out.status = code; return res; },
    json(body: unknown) { out.body = body; return res; },
  };
  return { res, out };
}

async function deliver(body: Record<string, unknown>, opts: { secret?: string | null; method?: string; runMode?: string } = {}) {
  const headers: Record<string, string> = {};
  const secret = opts.secret === undefined ? SECRET : opts.secret;
  if (secret !== null) headers['x-webhook-secret'] = secret;
  if (opts.runMode) headers['x-rupert-run-mode'] = opts.runMode;
  const { res, out } = fakeRes();
  await handleSwarmWebhook({ method: opts.method ?? 'POST', headers, body }, res);
  return out;
}

const fromLife = (type: string, payload: unknown, extra: Record<string, unknown> = {}) =>
  ({ commandId: 'cmd-123', type, payload, fromAgentId: 'rupert-life', ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  process.env['SWARM_WEBHOOK_SECRET'] = SECRET;
});
afterEach(() => { delete process.env['SWARM_WEBHOOK_SECRET']; });

describe('webhook secret', () => {
  it('401 without the x-webhook-secret header', async () => {
    const out = await deliver(fromLife('CLICKUP_QUERY', { type: 'getTaskFull', task: 'abc' }), { secret: null });
    expect(out.status).toBe(401);
    expect(handlePmClickUpQuery).not.toHaveBeenCalled();
  });

  it('401 on a wrong secret', async () => {
    const out = await deliver(fromLife('WORK_ALERTS_QUERY', {}), { secret: 'nope' });
    expect(out.status).toBe(401);
    expect(getDashboardData).not.toHaveBeenCalled();
  });

  it('401 when PM has no secret configured, even if the caller sends an empty one', async () => {
    delete process.env['SWARM_WEBHOOK_SECRET'];
    const out = await deliver(fromLife('VOICE_UPDATED', { kind: 'voice', id: 'robin' }), { secret: '' });
    expect(out.status).toBe(401);
  });

  it('405 on anything but POST', async () => {
    const out = await deliver({}, { method: 'GET' });
    expect(out.status).toBe(405);
  });

  it('the legacy types still pass the same check and answer { ok: true }', async () => {
    const payload = { requestId: 'r', attendeeEmail: '', durationMinutes: 30, windowStart: '2026-11-20', windowEnd: '2026-11-20' };
    const out = await deliver({ commandId: 'c', type: 'SCHEDULING_REQUEST', payload, fromAgentId: 'rupert-life' });
    expect(out).toEqual({ status: 200, body: { ok: true } });
    expect(handleSchedulingRequest).toHaveBeenCalledWith(payload);
  });

  it('400 on an unknown type', async () => {
    const out = await deliver({ commandId: 'c', type: 'NOPE', payload: {}, fromAgentId: 'rupert-life' });
    expect(out.status).toBe(400);
  });
});

describe('sender check (Life → PM types)', () => {
  for (const type of ['SCHEDULING_REQUEST', 'BOOKING_CONFIRM', 'TICKET_CREATE', 'CLICKUP_QUERY', 'WORK_ALERTS_QUERY', 'VOICE_UPDATED']) {
    it(`${type}: 403 from another agent`, async () => {
      const out = await deliver(fromLife(type, {}, { fromAgentId: 'rupert-pr' }));
      expect(out.status).toBe(403);
    });
    it(`${type}: 403 with no fromAgentId`, async () => {
      const out = await deliver({ commandId: 'c', type, payload: {} });
      expect(out.status).toBe(403);
    });
  }
});

describe('CLICKUP_QUERY', () => {
  it('replies with the ClickUp query response', async () => {
    const body = { ok: true, type: 'getTaskFull', data: { id: 'abc' }, substrate: { query_type: 'getTaskFull', match_count: 1, live_fetch_triggered: 'true' }, durationMs: 12 };
    vi.mocked(handlePmClickUpQuery).mockResolvedValueOnce(body as any);
    const out = await deliver(fromLife('CLICKUP_QUERY', { type: 'getTaskFull', task: 'abc' }));
    expect(handlePmClickUpQuery).toHaveBeenCalledWith({ type: 'getTaskFull', task: 'abc' });
    expect(out).toEqual({ status: 200, body: { ok: true, reply: body } });
  });

  it('500 when the query throws (the SE marks the command dead)', async () => {
    vi.mocked(handlePmClickUpQuery).mockRejectedValueOnce(new Error('clickup down'));
    const out = await deliver(fromLife('CLICKUP_QUERY', { type: 'queryTasks' }));
    expect(out.status).toBe(500);
    expect(out.body).toMatchObject({ ok: false, error: 'clickup down' });
  });
});

describe('WORK_ALERTS_QUERY', () => {
  const alerts = Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, subject: `s${i}` }));
  const recentClassifications = [{ action: 'create', emailSubject: 'x' }];
  const stats = { total: 1, created: 1, edited: 0, alerts: 0 };

  it('replies { unresolvedAlerts, recentClassifications, stats } as the dashboard returned them', async () => {
    vi.mocked(getDashboardData).mockResolvedValueOnce({ unresolvedAlerts: alerts, recentClassifications, stats } as any);
    const out = await deliver(fromLife('WORK_ALERTS_QUERY', {}));
    expect(getDashboardData).toHaveBeenCalledWith(50, false);
    expect(out).toEqual({ status: 200, body: { ok: true, reply: { unresolvedAlerts: alerts, recentClassifications, stats } } });
  });

  it('honors limit on the alerts', async () => {
    vi.mocked(getDashboardData).mockResolvedValueOnce({ unresolvedAlerts: alerts, recentClassifications, stats } as any);
    const out = await deliver(fromLife('WORK_ALERTS_QUERY', { limit: 3 }));
    expect(out.body.reply.unresolvedAlerts.map((a: any) => a.id)).toEqual(['a0', 'a1', 'a2']);
    expect(out.body.reply.recentClassifications).toEqual(recentClassifications);
  });

  it('limit is clamped to 1..200, default 50', () => {
    expect(workAlertsLimit(undefined)).toBe(50);
    expect(workAlertsLimit({ limit: 'x' })).toBe(50);
    expect(workAlertsLimit({ limit: 0 })).toBe(50);
    expect(workAlertsLimit({ limit: 7.9 })).toBe(7);
    expect(workAlertsLimit({ limit: 9999 })).toBe(200);
  });
});

describe('VOICE_UPDATED', () => {
  it('voice: invalidates the voice cache and acks with no reply', async () => {
    const out = await deliver(fromLife('VOICE_UPDATED', { kind: 'voice', id: 'robin', path: 'voices/robin.md', updatedAt: '2026-11-09T00:00:00Z' }));
    expect(invalidateVoiceCache).toHaveBeenCalledWith('robin');
    expect(invalidateNarrativeCache).not.toHaveBeenCalled();
    expect(out).toEqual({ status: 200, body: { ok: true } });
  });

  it('narrative: invalidates the narrative cache, taking the id from the path when absent', async () => {
    const out = await deliver(fromLife('VOICE_UPDATED', { kind: 'narrative', path: 'narrative/northstar.md' }));
    expect(invalidateNarrativeCache).toHaveBeenCalledWith('northstar');
    expect(out.status).toBe(200);
  });

  it('an unknown kind logs and acks', async () => {
    const out = await deliver(fromLife('VOICE_UPDATED', { kind: 'other', id: 'x' }));
    expect(invalidateVoiceCache).not.toHaveBeenCalled();
    expect(out).toEqual({ status: 200, body: { ok: true } });
  });

  it('skillIdOf', () => {
    expect(skillIdOf({ id: 'a' })).toBe('a');
    expect(skillIdOf({ path: 'voices/b.md' })).toBe('b');
    expect(skillIdOf({})).toBeNull();
  });
});

for (const body of [null, [], 'body', { type: 'SCHEDULING_REQUEST', payload: {} }]) {
  it('rejects a malformed envelope', async () => {
    const { res, out } = fakeRes();
    await handleSwarmWebhook({ method: 'POST', headers: { 'x-webhook-secret': SECRET }, body }, res);
    expect(out.status).toBe(400); expect(handleSchedulingRequest).not.toHaveBeenCalled();
  });
}
it('does not coerce an array webhook-secret header into a valid credential', async () => {
  const { res, out } = fakeRes();
  await handleSwarmWebhook({ method: 'POST', headers: { 'x-webhook-secret': [SECRET] }, body: fromLife('WORK_ALERTS_QUERY', {}) }, res);
  expect(out.status).toBe(401); expect(getDashboardData).not.toHaveBeenCalled();
});
