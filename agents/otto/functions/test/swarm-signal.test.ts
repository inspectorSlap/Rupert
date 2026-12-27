/**
 * swarmSignal — Otto's Swarm Exchange webhook.
 * Auth, the sender check, the reply protocol, and ONE implementation: every OTTO_ADMIN op runs the very
 * function the HTTP admin API runs (admin/ops.ts runAdminOp), down to the same service core with the same args.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ServiceError } from '../src/lib/errors';

const FAKE_DB = { fake: 'db' };
vi.mock('../src/lib/runtime', async (orig) => ({ ...(await orig<typeof import('../src/lib/runtime')>()), getDb: () => FAKE_DB }));
vi.mock('../src/services/adminConfig', () => ({ getConfigCore: vi.fn(), setConfigCore: vi.fn() }));
vi.mock('../src/services/adminSchedule', () => ({
  getScheduleCore: vi.fn(), setScheduleCore: vi.fn(), previewDayCore: vi.fn(), sendNudgeCore: vi.fn(), setDayStateAdminCore: vi.fn(),
}));
vi.mock('../src/admin/ops', async (orig) => {
  const m = await orig<typeof import('../src/admin/ops')>();
  return { ...m, runAdminOp: vi.fn(m.runAdminOp) };
});

import * as configCores from '../src/services/adminConfig';
import * as scheduleCores from '../src/services/adminSchedule';
import { runAdminOp, OTTO_ADMIN_OPS, ADMIN_OPS, type OttoAdminOp } from '../src/admin/ops';
import { adminGetConfig, adminSetConfig } from '../src/admin/adminApi';
import { adminGetSchedule, adminSetSchedule, adminPreviewDay, adminSendNudge, adminSetDayState } from '../src/admin/adminV2Api';
import { handleSwarmSignal, webhookAuthorized, type SignalRequest } from '../src/exchange/swarmSignal';

const SECRET = 'webhook-secret';
const ADMIN_KEY = 'admin-key';

const VALID_CONFIG = { schedule: { wake: '07:30', bedtime: '21:30', nightStart: null, schoolStart: '09:00', schoolEnd: '15:00' } };

/** Each op: its HTTP endpoint, method, a request body, the core it reaches, and what that core answers. */
const CASES: Record<OttoAdminOp, { http: any; method: 'GET' | 'POST'; body: any; core: any; returns: any; args: (body: any) => unknown[] }> = {
  getConfig: { http: adminGetConfig, method: 'GET', body: undefined, core: configCores.getConfigCore, returns: { routine: { tz: 'America/New_York' }, schedule: {}, updatedAt: 'u1' }, args: () => [FAKE_DB] },
  setConfig: { http: adminSetConfig, method: 'POST', body: VALID_CONFIG, core: configCores.setConfigCore, returns: { wrote: ['schedule'] }, args: () => [FAKE_DB, expect.objectContaining({ schedule: VALID_CONFIG.schedule })] },
  getSchedule: { http: adminGetSchedule, method: 'GET', body: undefined, core: scheduleCores.getScheduleCore, returns: { tz: 'America/New_York', baseline: {}, fixtures: [], occurrences: [], oneoffs: [], revision: 0 }, args: () => [FAKE_DB] },
  setSchedule: { http: adminSetSchedule, method: 'POST', body: { expectedRevision: 1, tz: 'America/New_York' }, core: scheduleCores.setScheduleCore, returns: { wrote: ['tz'], revision: 2 },
    args: (b) => [FAKE_DB, b] },
  previewDay: { http: adminPreviewDay, method: 'POST', body: { date: '2026-11-09' }, core: scheduleCores.previewDayCore, returns: { date: '2026-11-09', phases: [], flags: [] }, args: () => [FAKE_DB, '2026-11-09'] },
  setDayState: { http: adminSetDayState, method: 'POST', body: { date: '2026-11-09', done: ['shower'] }, core: scheduleCores.setDayStateAdminCore, returns: { date: '2026-11-09' },
    args: (b) => [FAKE_DB, { date: b.date, done: b.done, choices: undefined }] },
  sendNudge: { http: adminSendNudge, method: 'POST', body: { context: 'free', from: 'dad', text: 'Nice work' }, core: scheduleCores.sendNudgeCore, returns: { id: 'n1' },
    args: (b) => [FAKE_DB, { context: b.context, from: b.from, text: b.text, cta: undefined, date: undefined }] },
};

/** Drive an onRequest function with a minimal request/response. */
async function callHttp(fn: any, method: string, body: unknown, key = ADMIN_KEY): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'x-otto-admin-key': key };
  const req: any = { method, body, headers, get: (h: string) => headers[h.toLowerCase()], header: (h: string) => headers[h.toLowerCase()] };
  const out = { status: 200, body: undefined as any };
  const res: any = {
    status(s: number) { out.status = s; return res; },
    json(b: unknown) { out.body = b; return res; },
    set() { return res; }, setHeader() { return res; }, on() { return res; }, end() { return res; },
  };
  await fn(req, res);
  return out;
}

const delivery = (over: Partial<SignalRequest> & { body?: any } = {}): SignalRequest => ({
  method: 'POST', secret: SECRET, runMode: 'production',
  body: { commandId: 'cmd-1', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op: 'getConfig' } },
  ...over,
});

beforeEach(() => {
  process.env.SWARM_WEBHOOK_SECRET = SECRET;
  process.env.OTTO_ADMIN_KEY = ADMIN_KEY;
  vi.clearAllMocks();
  for (const c of Object.values(CASES)) c.core.mockResolvedValue(c.returns);
});
afterEach(() => { delete process.env.SWARM_WEBHOOK_SECRET; delete process.env.OTTO_ADMIN_KEY; });

describe('auth', () => {
  it('accepts the secret, constant-time, trimmed', async () => {
    expect(await webhookAuthorized(SECRET)).toBe(true);
    expect(await webhookAuthorized(` ${SECRET} `)).toBe(true);
  });

  it.each([
    ['a wrong secret', 'nope'],
    ['a secret of another length', SECRET + 'x'],
    ['no header', undefined],
    ['an empty header', ''],
  ])('401s %s, and runs nothing', async (_, secret) => {
    const r = await handleSwarmSignal(delivery({ secret }));
    expect(r).toEqual({ status: 401, body: { ok: false, error: 'unauthorized' } });
    expect(runAdminOp).not.toHaveBeenCalled();
  });

  it('401s everything when SWARM_WEBHOOK_SECRET is not bound', async () => {
    delete process.env.SWARM_WEBHOOK_SECRET;
    expect((await handleSwarmSignal(delivery())).status).toBe(401);
    expect(runAdminOp).not.toHaveBeenCalled();
  });

  it('405s anything but POST', async () => {
    expect((await handleSwarmSignal(delivery({ method: 'GET' }))).status).toBe(405);
  });
});

describe('rejections', () => {
  it.each([
    ['an unknown type', { commandId: 'c', type: 'LEAD_NOTIFY', fromAgentId: 'rupert-life', payload: {} }],
    ['no type', { commandId: 'c', fromAgentId: 'rupert-life', payload: { op: 'getConfig' } }],
    ['no body', undefined],
  ])('400s %s', async (_, body) => {
    const r = await handleSwarmSignal(delivery({ body }));
    expect(r.status).toBe(400);
    expect(r.body.ok).toBe(false);
    expect(runAdminOp).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown op', 'deleteEverything'],
    ['no op', undefined],
    ['a prototype key', 'toString'],
  ])('400s %s', async (_, op) => {
    const r = await handleSwarmSignal(delivery({ body: { commandId: 'c', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op } } }));
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('unknown op');
    expect(runAdminOp).not.toHaveBeenCalled();
  });

  it.each([['rupert-pm'], ['rupert-dev'], [''], [undefined]])('403s an OTTO_ADMIN from %s (Life only)', async (fromAgentId) => {
    const r = await handleSwarmSignal(delivery({ body: { commandId: 'c', type: 'OTTO_ADMIN', fromAgentId, payload: { op: 'setSchedule', body: {} } } }));
    expect(r.status).toBe(403);
    expect(runAdminOp).not.toHaveBeenCalled();
    expect(scheduleCores.setScheduleCore).not.toHaveBeenCalled();
  });
});

describe('one implementation: each op runs the same function as the admin API', () => {
  it('the op list is the contract\'s seven, and each has an implementation', () => {
    expect([...OTTO_ADMIN_OPS].sort()).toEqual(['getConfig', 'getSchedule', 'previewDay', 'sendNudge', 'setConfig', 'setDayState', 'setSchedule']);
    expect(Object.keys(ADMIN_OPS).sort()).toEqual([...OTTO_ADMIN_OPS].sort());
    expect(Object.keys(CASES).sort()).toEqual([...OTTO_ADMIN_OPS].sort());
  });

  it.each(OTTO_ADMIN_OPS.map((op) => [op]))('%s: the HTTP door and the webhook reach the same core with the same args and answer the same body', async (op) => {
    const c = CASES[op as OttoAdminOp];

    const http = await callHttp(c.http, c.method, c.body);
    expect(http.status).toBe(200);
    expect(runAdminOp).toHaveBeenLastCalledWith(op, c.body);

    const se = await handleSwarmSignal(delivery({ body: { commandId: 'cmd-9', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op, body: c.body } } }));
    expect(runAdminOp).toHaveBeenLastCalledWith(op, c.body);
    expect(runAdminOp).toHaveBeenCalledTimes(2);

    expect(c.core).toHaveBeenCalledTimes(2);
    expect(c.core.mock.calls[0]).toEqual(c.args(c.body));
    expect(c.core.mock.calls[1]).toEqual(c.core.mock.calls[0]);

    // The reply is the admin API's response body, as it is.
    expect(se).toEqual({ status: 200, body: { ok: true, reply: http.body } });
    expect(http.body).toEqual({ ok: true, ...c.returns });
  });
});

describe('the reply', () => {
  it('is { ok: true, reply: <the op response> }', async () => {
    const r = await handleSwarmSignal(delivery());
    expect(r).toEqual({ status: 200, body: { ok: true, reply: { ok: true, ...CASES.getConfig.returns } } });
  });

  it('carries a client mistake as the op\'s own { ok: false, error } — the same body the HTTP door 400s with', async () => {
    const body = { routine: { week: { '1': [{ id: 'x', label: 'X', kind: 'sport', start: '6pm', end: '19:00' }] } } };
    const http = await callHttp(adminSetConfig, 'POST', body);
    expect(http.status).toBe(400);
    const se = await handleSwarmSignal(delivery({ body: { commandId: 'c', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op: 'setConfig', body } } }));
    expect(se).toEqual({ status: 200, body: { ok: true, reply: http.body } });
    expect(se.body.reply).toMatchObject({ ok: false, error: expect.stringContaining('start') });
    expect(configCores.setConfigCore).not.toHaveBeenCalled();
  });

  it('maps a ServiceError the way the v2 endpoints do (here a 404 → reply { ok: false, error })', async () => {
    vi.mocked(scheduleCores.previewDayCore).mockRejectedValue(new ServiceError('not-found', 'no such date'));
    const http = await callHttp(adminPreviewDay, 'POST', { date: '2026-13-40' });
    expect(http).toEqual({ status: 404, body: { ok: false, error: 'no such date' } });
    const se = await handleSwarmSignal(delivery({ body: { commandId: 'c', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op: 'previewDay', body: { date: '2026-13-40' } } } }));
    expect(se).toEqual({ status: 200, body: { ok: true, reply: { ok: false, error: 'no such date' } } });
  });

  it('returns HTTP 409 and carries the machine-readable stale-revision code through Exchange', async () => {
    vi.mocked(scheduleCores.setScheduleCore).mockRejectedValue(new ServiceError('aborted', 'Schedule changed.'));
    const body = { expectedRevision: 0, oneoffs: [] };
    const http = await callHttp(adminSetSchedule, 'POST', body);
    const se = await handleSwarmSignal(delivery({
      body: { commandId: 'c', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op: 'setSchedule', body } },
    }));
    expect(http).toEqual({ status: 409, body: { ok: false, code: 'aborted', error: 'Schedule changed.' } });
    expect(se).toEqual({ status: 200, body: { ok: true, reply: http.body } });
  });

  it('answers non-2xx on an internal failure, so the exchange dead-letters it', async () => {
    vi.mocked(scheduleCores.getScheduleCore).mockRejectedValue(new Error('firestore down'));
    const se = await handleSwarmSignal(delivery({ body: { commandId: 'c', type: 'OTTO_ADMIN', fromAgentId: 'rupert-life', payload: { op: 'getSchedule' } } }));
    expect(se).toEqual({ status: 500, body: { ok: false, error: 'internal' } });
  });
});

