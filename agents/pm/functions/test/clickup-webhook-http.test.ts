import { createHmac } from 'node:crypto';
import type { Response } from 'express';
import type { Request } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as webhook from '../src/clickup/webhook';
import { readClickUpWebhookSignatureEnforcement } from '../src/firestore/config';
import { clickupWebhook } from '../src/index';

const firestore = vi.hoisted(() => ({
  collection: vi.fn(),
  configGet: vi.fn(),
  doc: vi.fn(),
  set: vi.fn(),
  now: vi.fn(),
}));
vi.mock('../src/platform/whereabouts', () => ({ findOperator: async () => {}, learnZones: async () => {} }));
vi.mock('../src/firestore/admin', () => ({
  db: { collection: firestore.collection, doc: () => ({ get: firestore.configGet }) },
  admin: { firestore: { Timestamp: { now: firestore.now } } },
}));
vi.mock('../src/firestore/config', async original => ({
  ...await original<object>(),
  readClickUpWebhookSignatureEnforcement: vi.fn(async () => true),
}));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const realDispatch = webhook.handleClickUpWebhook;
const secret = ' wh-test-secret ';
const body = { event: 'taskDeleted', task_id: 'fixture-é' };
const rawBody = Buffer.from('{  "event" : "taskDeleted",\n  "task_id": "fixture-é" }\n');
const sign = (bytes: Buffer, key = secret) => createHmac('sha256', key).update(bytes).digest('hex');
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CLICKUP_WEBHOOK_SECRET', secret);
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(readClickUpWebhookSignatureEnforcement).mockResolvedValue(true);
  vi.spyOn(webhook, 'handleClickUpWebhook').mockResolvedValue(undefined);
  firestore.collection.mockReturnValue({ doc: firestore.doc });
  firestore.doc.mockReturnValue({ set: firestore.set });
  firestore.now.mockReturnValue('fixture-timestamp');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function invoke(input: { method?: string; rawBody?: unknown; signature?: unknown } = {}) {
  const readBody = vi.fn(() => {
    throw new Error('Webhook must authenticate and decode the original bytes');
  });
  const req = {
    method: input.method ?? 'POST',
    rawBody: input.rawBody,
    headers: { 'x-signature': input.signature },
    get body() { return readBody(); },
  } as unknown as Request;
  const res = {
    status: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  await clickupWebhook(req, res as unknown as Response);
  return { ...res, readBody };
}

function expectNoEffects(): void {
  for (const effect of [webhook.handleClickUpWebhook, firestore.collection, fetchMock]) {
    expect(effect).not.toHaveBeenCalled();
  }
}

describe('inbound ClickUp webhook signature boundary', () => {
  it.each([undefined, '', '  \t\n'])('fails closed when the secret is missing or blank (%j)', async value => {
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', value);
    const res = await invoke({ rawBody, signature: sign(rawBody) });
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ error: 'Webhook verification unavailable' });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('ClickUp webhook signature verification did not pass', { enforce: true, reason: 'unconfigured' });
    expect(res.readBody).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it.each([undefined, Buffer.alloc(0), rawBody.toString(), Uint8Array.from(rawBody)])('requires the original Buffer (%j)', async bytes => {
    const res = await invoke({ rawBody: bytes, signature: sign(rawBody) });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.readBody).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it.each([
    ['absent', undefined],
    ['array', [sign(rawBody)]],
    ['non-string', 123],
    ['wrong length', 'a'.repeat(63)],
    ['non-hex', 'z'.repeat(64)],
    ['newline', `${'a'.repeat(63)}\n`],
    ['wrong secret', sign(rawBody, 'other-secret')],
    ['trimmed secret', sign(rawBody, secret.trim())],
    ['reserialized JSON', sign(Buffer.from(JSON.stringify(body)))],
    ['tampered payload', sign(Buffer.from(rawBody.toString().replace('fixture-é', 'different-task')))],
  ] as const)('rejects a %s signature in enforcement mode', async (_case, signature) => {
    const res = await invoke({ rawBody, signature });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Unauthorized' });
    expect(res.readBody).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it('restricts the endpoint to POST before any effects', async () => {
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', undefined);
    const res = await invoke({ method: 'GET' });
    expect(res.status).toHaveBeenCalledWith(405);
    expect(res.readBody).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expectNoEffects();
  });

  it('authenticates a noncanonical Unicode JSON Buffer view and dispatches the original parsed payload', async () => {
    const padded = Buffer.concat([Buffer.from('before'), rawBody, Buffer.from('after')]);
    const view = padded.subarray(6, padded.length - 5);
    const res = await invoke({ rawBody: view, signature: sign(view).toUpperCase() });
    expect(view.byteOffset).toBeGreaterThan(0);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true });
    expect(res.readBody).not.toHaveBeenCalled();
    expect(webhook.handleClickUpWebhook).toHaveBeenCalledExactlyOnceWith(body);

  });

  it('lets only the signed request reach the real task deletion mutation', async () => {
    vi.mocked(webhook.handleClickUpWebhook).mockImplementation(realDispatch);
    const denied = await invoke({ rawBody });
    expect(denied.status).toHaveBeenCalledWith(401);
    expectNoEffects();

    const valid = await invoke({ rawBody, signature: sign(rawBody) });
    expect(valid.json).toHaveBeenCalledExactlyOnceWith({ ok: true });
    expect(firestore.collection).toHaveBeenCalledExactlyOnceWith('clickupTasks');
    expect(firestore.doc).toHaveBeenCalledExactlyOnceWith(body.task_id);
    expect(firestore.set).toHaveBeenCalledExactlyOnceWith({ status: 'deleted', lastUpdated: 'fixture-timestamp' }, { merge: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ClickUp key ring rollout', () => {
  const studio = { workspaceId: '100000001', webhookId: 'fixture-studio', secret: 'studio-fixture-key' };
  const booking = { workspaceId: '100000002', webhookId: 'fixture-booking', secret: 'booking-fixture-key' };

  it.each([studio, booking])('accepts a signature from workspace $workspaceId based on the matching key', async key => {
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', JSON.stringify([studio, booking]));
    const payload = { ...body, webhook_id: 'spoofed-id' };
    const bytes = Buffer.from(JSON.stringify(payload));
    const signature = sign(bytes, key.secret);
    const res = await invoke({ rawBody: bytes, signature });
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true });
    expect(webhook.handleClickUpWebhook).toHaveBeenCalledExactlyOnceWith(payload);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('ClickUp webhook signature verified', {
      enforce: true, workspaceId: key.workspaceId, webhookId: key.webhookId,
    });
    const logs = JSON.stringify(vi.mocked(logger.info).mock.calls);
    for (const sensitive of [studio.secret, booking.secret, signature, 'spoofed-id', body.task_id]) expect(logs).not.toContain(sensitive);
  });

  it('logs a verified workspace match before enforcement is enabled', async () => {
    vi.mocked(readClickUpWebhookSignatureEnforcement).mockResolvedValue(false);
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', JSON.stringify([studio, booking]));
    const res = await invoke({ rawBody, signature: sign(rawBody, booking.secret) });
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true });
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('ClickUp webhook signature verified', {
      enforce: false, workspaceId: booking.workspaceId, webhookId: booking.webhookId,
    });
  });

  it.each([undefined, '[malformed', JSON.stringify([studio, booking])])('reports a verification miss during shadow rollout', async binding => {
    vi.mocked(readClickUpWebhookSignatureEnforcement).mockResolvedValue(false);
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', binding);
    const res = await invoke({ rawBody, signature: sign(rawBody, 'mismatch') });
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true });
    expect(webhook.handleClickUpWebhook).toHaveBeenCalledExactlyOnceWith(body);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('ClickUp webhook signature verification did not pass',
      { enforce: false, reason: binding?.startsWith('[{') ? 'mismatch' : 'unconfigured' });
  });

  it('rejects a malformed key ring in enforcement mode', async () => {
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', JSON.stringify([studio, { ...booking, secret: studio.secret }]));
    const res = await invoke({ rawBody, signature: sign(rawBody, studio.secret) });
    expect(res.status).toHaveBeenCalledWith(503);
    expectNoEffects();
  });

  it.each([Buffer.from('not JSON'), Buffer.from('null'), Buffer.from([0x7b, 0xff])])('rejects malformed signed raw bytes', async bytes => {
    vi.mocked(readClickUpWebhookSignatureEnforcement).mockResolvedValue(false);
    const res = await invoke({ rawBody: bytes, signature: sign(bytes) });
    expect(res.status).toHaveBeenCalledWith(400);
    expectNoEffects();
  });

  it('continues dispatch after a read failure only while shadow mode is recently confirmed', async () => {
    const config = await vi.importActual<typeof import('../src/firestore/config')>('../src/firestore/config');
    config.invalidateConfigCache();
    vi.mocked(readClickUpWebhookSignatureEnforcement).mockImplementation(config.readClickUpWebhookSignatureEnforcement);
    firestore.configGet
      .mockResolvedValueOnce({ data: () => ({ clickupWebhookEnforceSignature: false }) })
      .mockRejectedValueOnce(new Error('settings unavailable'))
      .mockResolvedValueOnce({ data: () => ({ clickupWebhookEnforceSignature: true }) })
      .mockRejectedValueOnce(new Error('settings unavailable'));

    for (let index = 0; index < 2; index++) {
      const response = await invoke({ rawBody });
      expect(response.json).toHaveBeenCalledWith({ ok: true });
    }
    expect((await invoke({ rawBody })).status).toHaveBeenCalledWith(401);
    expect((await invoke({ rawBody })).status).toHaveBeenCalledWith(503);
    expect(webhook.handleClickUpWebhook).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['nothing is stored', {}, 401, 503],
    ['the check is stored as off', { clickupWebhookEnforceSignature: false }, 200, 200],
  ])('with a bad, missing or unconfigured signature when %s', async (_case, stored, refused, unconfigured) => {
    const config = await vi.importActual<typeof import('../src/firestore/config')>('../src/firestore/config');
    config.invalidateConfigCache();
    vi.mocked(readClickUpWebhookSignatureEnforcement).mockImplementation(config.readClickUpWebhookSignatureEnforcement);
    firestore.configGet.mockResolvedValue({ exists: true, data: () => stored });
    const statusOf = async (signature?: string) => (await invoke({ rawBody, signature })).status.mock.calls[0]?.[0] ?? 200;
    expect(await statusOf(sign(rawBody, 'other-secret'))).toBe(refused);
    expect(await statusOf()).toBe(refused);
    vi.stubEnv('CLICKUP_WEBHOOK_SECRET', '');
    expect(await statusOf(sign(rawBody))).toBe(unconfigured);
    expect(webhook.handleClickUpWebhook).toHaveBeenCalledTimes(refused === 200 ? 3 : 0);
  });

  it('does not enter shadow mode if the authoritative setting cannot be read', async () => {
    vi.mocked(readClickUpWebhookSignatureEnforcement).mockRejectedValue(new Error('store offline'));
    const res = await invoke({ rawBody });
    expect(res.status).toHaveBeenCalledWith(503);
    expectNoEffects();
  });
});
