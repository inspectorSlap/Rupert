import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({
  db: { collection: () => ({ doc: () => ({ set: async () => {} }) }) },
  admin: { firestore: { Timestamp: { now: () => ({}) } } },
}));
vi.mock('../src/gmail/auth', () => ({ getCalendarApi: vi.fn() }));

import * as logger from 'firebase-functions/logger';
import { sendSystemAlert, operatorAlertPayload } from '../src/gchat/notify';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock = vi.fn(async () => json(200, { commandId: 'cmd-42', status: 'accepted' }));
  vi.stubGlobal('fetch', fetchMock);
  process.env.SWARM_API_KEY = 'pm-se-key';
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SWARM_API_KEY;
});

describe('sendSystemAlert → OPERATOR_ALERT', () => {
  it('posts OPERATOR_ALERT to the exchange with the plan payload, under PM\'s own SE key', async () => {
    await sendSystemAlert('Lens unreachable', 'no answer for 5 min', 'critical');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toBe('https://exchange.pm.example/postCommand');
    expect(init.method).toBe('POST');
    expect(init.headers['x-swarm-api-key']).toBe('pm-se-key');
    expect(init.headers['x-rupert-run-mode']).toBe('production');
    const body = JSON.parse(init.body);
    expect(body.type).toBe('OPERATOR_ALERT');
    expect(body.idempotencyKey).toMatch(/^pm-operator-alert-/);
    expect(body.payload).toEqual({
      origin: 'pm', title: 'Lens unreachable', detail: 'no answer for 5 min', severity: 'critical', batchKey: 'pm-alert:Lens unreachable',
    });
  });

  it('never calls Life\'s enqueueItem or sends the old shared key', async () => {
    await sendSystemAlert('t', 'm', 'warning');
    for (const [url, init] of fetchMock.mock.calls as Array<[string, any]>) {
      expect(url).not.toMatch(/enqueueitem/i);
      expect(JSON.stringify(init.headers)).not.toContain('old-shared-key');
    }
  });

  it('each alert gets its own idempotency key (a repeat is not deduped away by the exchange)', async () => {
    await sendSystemAlert('same', 'm', 'info');
    await sendSystemAlert('same', 'm', 'info');
    const keys = (fetchMock.mock.calls as Array<[string, any]>).map(([, i]) => JSON.parse(i.body).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('batchKey is capped at 120 characters', () => {
    expect(operatorAlertPayload('x'.repeat(300), 'm', 'warning').batchKey).toHaveLength(120);
  });

  it('an exchange rejection is logged loudly, never thrown', async () => {
    fetchMock.mockImplementation(async () => new Response('bad', { status: 400 }));
    await expect(sendSystemAlert('t', 'm', 'critical')).resolves.toBeUndefined();
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(expect.stringContaining('OPERATOR_ALERT not delivered'), expect.objectContaining({ title: 't', severity: 'critical' }));
  });

  it('a network failure is retried, then logged loudly', async () => {
    fetchMock.mockImplementation(async () => { throw new Error('fetch failed'); });
    await expect(sendSystemAlert('t', 'm')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(vi.mocked(logger.error)).toHaveBeenCalled();
  });

  it('without SWARM_API_KEY nothing is posted and the miss is logged', async () => {
    delete process.env.SWARM_API_KEY;
    await sendSystemAlert('t', 'm');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.mocked(logger.error)).toHaveBeenCalled();
  });
});
