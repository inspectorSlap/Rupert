import type { Response as ExpressResponse } from 'express';
import type { Request } from 'firebase-functions/v2/https';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from 'firebase-functions/logger';
import * as pm from '../src/index';

const verifyIdToken = vi.hoisted(() => vi.fn());
const effects = vi.hoisted(() => ({
  setupGmailWatch: vi.fn(),
  monitorGmailCredential: vi.fn(),
  setupBigQueryDataset: vi.fn(),
  runHistoricalBatch: vi.fn(),
  getDashboardData: vi.fn(),
  getFirestore: vi.fn(),
  syncAllClickUpTasks: vi.fn(),
  catchUpByTaskIds: vi.fn(),
  catchUpOverAllLists: vi.fn(),
  upsertSender: vi.fn(),
  upsertBrand: vi.fn(),
  upsertClickUpList: vi.fn(),
  checkPmHealth: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('../src/platform/whereabouts', () => ({ findOperator: async () => {}, learnZones: async () => {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken }) }));
vi.mock('firebase-admin/firestore', async original => ({ ...await original<object>(), getFirestore: effects.getFirestore }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/gmail/watch', async original => ({ ...await original<object>(), setupGmailWatch: effects.setupGmailWatch }));
vi.mock('../src/gmail/credential-health', () => ({ monitorGmailCredential: effects.monitorGmailCredential }));
vi.mock('../src/hil/bigquery', async original => ({ ...await original<object>(), setupBigQueryDataset: effects.setupBigQueryDataset }));
vi.mock('../src/batch/historical', () => ({ runHistoricalBatch: effects.runHistoricalBatch }));
vi.mock('../src/firestore/db', async original => ({
  ...await original<object>(),
  getDashboardData: effects.getDashboardData,
  upsertSender: effects.upsertSender,
  upsertBrand: effects.upsertBrand,
  upsertClickUpList: effects.upsertClickUpList,
}));
vi.mock('../src/clickup/sync', () => ({
  syncAllClickUpTasks: effects.syncAllClickUpTasks,
  catchUpOverAllLists: effects.catchUpOverAllLists,
}));
vi.mock('../src/clickup/catchup', async original => ({ ...await original<object>(), catchUpByTaskIds: effects.catchUpByTaskIds }));
vi.mock('../src/platform/health', async original => ({ ...await original<object>(), checkPmHealth: effects.checkPmHealth }));

const owner = {
  email: 'ROBIN.ELLIS@NORTHSTAR.EXAMPLE',
  email_verified: true,
  firebase: { sign_in_provider: 'google.com' },
};
const outsider = { ...owner, email: 'outsider@example.test' };
const authorization = 'Bearer fixture-id-token';
const routes = [
  ['setupWatch', 'POST'],
  ['gmailCredentialHealthNow', 'GET'],
  ['setupBigQuery', 'POST'],
  ['runDryRunBatch', 'POST'],
  ['api', 'GET'],
  ['registerClickUpWebhook', 'POST'],
  ['backfillClickUpTasks', 'POST'],
  ['syncClickUpTasksNow', 'POST'],
  ['catchUpDraftsNow', 'POST'],
  ['seedSenders', 'POST'],
  ['seedConfig', 'POST'],
  ['pmHealthNow', 'GET'],
] as const;

type Route = (typeof routes)[number][0];

async function invoke(name: Route, options: {
  method?: string;
  authorization?: string;
  path?: string;
  query?: Record<string, string>;
  body?: unknown;
  unreadableInput?: boolean;
} = {}) {
  const method = options.method ?? routes.find(([route]) => route === name)?.[1];
  const headers = { authorization: options.authorization, 'x-user-email': owner.email };
  const readInput = vi.fn(() => { throw new Error('Unexpected input read'); });
  const req = {
    method,
    headers,
    get: (field: string) => headers[field.toLowerCase() as keyof typeof headers],
    get body() { return options.unreadableInput ? readInput() : options.body; },
    get path() { return options.unreadableInput ? readInput() : options.path ?? '/api/dashboard'; },
    get query() { return options.unreadableInput ? readInput() : options.query ?? {}; },
  } as unknown as Request;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  };
  await pm[name](req, res as unknown as ExpressResponse);
  return { ...res, readInput };
}

beforeEach(() => {
  vi.resetAllMocks();
  verifyIdToken.mockResolvedValue(owner);
  effects.fetch.mockRejectedValue(new Error('Unexpected network request'));
  vi.stubGlobal('fetch', effects.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function expectNoEffects(): void {
  for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled();
}

describe.each(routes)('%s operator boundary', (name, method) => {
  it('rejects missing credentials before reading input', async () => {
    const res = await invoke(name, { method, unreadableInput: true });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.readInput).not.toHaveBeenCalled();
    expect(verifyIdToken).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it('rejects an invalid or revoked ID token before reading input', async () => {
    verifyIdToken.mockRejectedValue(new Error('fixture Firebase verification failure'));
    const res = await invoke(name, { method, authorization, unreadableInput: true });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.readInput).not.toHaveBeenCalled();
    expect(verifyIdToken).toHaveBeenCalledExactlyOnceWith('fixture-id-token', true);
    expectNoEffects();
  });

  it('denies a non-operator even with spoofed operator claims in the headers and body', async () => {
    verifyIdToken.mockResolvedValue(outsider);
    const res = await invoke(name, { method, authorization, body: { ...owner, auth: { token: owner } } });
    expect(res.status).toHaveBeenCalledWith(403);
    expectNoEffects();
  });
});

it.each(['Basic fixture-id-token', 'Bearer', 'Bearer a b', 'Bearer a, Bearer b'])('rejects malformed Authorization (%s)', async header => {
  const res = await invoke('api', { authorization: header, unreadableInput: true });
  expect(res.status).toHaveBeenCalledWith(401);
  expect(verifyIdToken).not.toHaveBeenCalled();
  expectNoEffects();
});

it.each([
  { ...owner, email_verified: false },
  { ...owner, email_verified: 'true' },
  { ...owner, firebase: { sign_in_provider: 'password' } },
  { ...owner, firebase: {} },
  { ...owner, email: [owner.email] },
])('denies verified ID tokens with insufficient operator claims (%j)', async claims => {
  verifyIdToken.mockResolvedValue(claims);
  const res = await invoke('api', { authorization, unreadableInput: true });
  expect(res.status).toHaveBeenCalledWith(403);
  expect(res.readInput).not.toHaveBeenCalled();
  expectNoEffects();
});

it('allows effect-free dashboard CORS preflight without verification', async () => {
  const res = await invoke('api', { method: 'OPTIONS', unreadableInput: true });
  expect(res.status).toHaveBeenCalledWith(204);
  expect(res.set).toHaveBeenCalledWith('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  expect(res.readInput).not.toHaveBeenCalled();
  expect(verifyIdToken).not.toHaveBeenCalled();
  expectNoEffects();
});

it.each(['seedSenders', 'seedConfig'] as const)('requires POST for %s', async name => {
  const res = await invoke(name, { method: 'GET', authorization, unreadableInput: true });
  expect(res.status).toHaveBeenCalledWith(405);
  expect(verifyIdToken).not.toHaveBeenCalled();
  expectNoEffects();
});

it('serves dashboard data and resolves alerts for a verified operator', async () => {
  const data = { classifications: [], alerts: [], stats: {} };
  effects.getDashboardData.mockResolvedValue(data);
  const read = await invoke('api', { authorization, query: { dryRun: 'true' } });
  expect(read.json).toHaveBeenCalledWith(data);
  expect(effects.getDashboardData).toHaveBeenCalledExactlyOnceWith(50, true);

  const update = vi.fn();
  const doc = vi.fn(() => ({ update }));
  const collection = vi.fn(() => ({ doc }));
  effects.getFirestore.mockReturnValue({ collection });
  const write = await invoke('api', { method: 'POST', authorization, path: '/api/alerts/fixture-alert' });
  expect(write.json).toHaveBeenCalledWith({ ok: true });
  expect(collection).toHaveBeenCalledExactlyOnceWith('alerts');
  expect(doc).toHaveBeenCalledExactlyOnceWith('fixture-alert');
  expect(update).toHaveBeenCalledExactlyOnceWith({ resolved: true });
});

it('keeps the Gmail watch cursor unless reset is explicitly requested', async () => {
  await invoke('setupWatch', { authorization });
  await invoke('setupWatch', { authorization, body: { resetCursor: 'true' } });
  await invoke('setupWatch', { authorization, body: { resetCursor: true } });
  expect(effects.setupGmailWatch.mock.calls).toEqual([[{ resetCursor: false }], [{ resetCursor: false }], [{ resetCursor: true }]]);
});

it('defaults historical batches and both draft catch-up modes to dry-run', async () => {
  await invoke('runDryRunBatch', { authorization });
  await invoke('runDryRunBatch', { authorization, body: { days: 3, dryRun: false } });
  expect(effects.runHistoricalBatch.mock.calls).toEqual([[{ days: 30, dryRun: true }], [{ days: 3, dryRun: false }]]);

  await invoke('catchUpDraftsNow', { authorization });
  await invoke('catchUpDraftsNow', { authorization, body: { recencyDays: 7, cap: 2, dryRun: false } });
  expect(effects.catchUpOverAllLists.mock.calls)
    .toEqual([[{ recencyDays: 30, cap: 25, dryRun: true }], [{ recencyDays: 7, cap: 2, dryRun: false }]]);

  await invoke('catchUpDraftsNow', { authorization, body: { taskIds: ['task-1'], dryRun: 'false' } });
  await invoke('catchUpDraftsNow', { authorization, body: { taskIds: ['task-1'], dryRun: false } });
  expect(effects.catchUpByTaskIds.mock.calls)
    .toEqual([[['task-1'], { cap: 25, dryRun: true }], [['task-1'], { cap: 25, dryRun: false }]]);
});

it('returns the registration secret to the operator without logging it or echoing provider errors', async () => {
  vi.stubEnv('CLICKUP_API_TOKEN', 'fixture-clickup-token');
  const secret = 'fixture-webhook-secret';
  effects.fetch
    .mockResolvedValueOnce(Response.json({ id: 'webhook-id', webhook: { secret } }))
    .mockResolvedValueOnce(new Response(`Provider returned ${secret}`, { status: 500 }));
  const success = await invoke('registerClickUpWebhook', { authorization, body: { teamId: 'fixture-team' } });
  expect(success.json).toHaveBeenCalledWith({ ok: true, id: 'webhook-id', secret });
  expect(logger.info).toHaveBeenCalledExactlyOnceWith('ClickUp webhook registered', { id: 'webhook-id' });

  const failure = await invoke('registerClickUpWebhook', { authorization, body: { teamId: 'fixture-team' } });
  expect(failure.status).toHaveBeenCalledWith(500);
  expect(failure.json).toHaveBeenCalledWith({ ok: false, error: 'ClickUp webhook registration failed' });
  expect(logger.error).toHaveBeenCalledExactlyOnceWith('ClickUp webhook registration failed');
  expect(logger.warn).not.toHaveBeenCalled();
});
