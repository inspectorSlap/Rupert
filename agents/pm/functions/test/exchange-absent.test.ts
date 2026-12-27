/** PM with no Exchange: one empty address, and he works alone. Trouble still reaches the operator, in Google Chat. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const folder = vi.hoisted(() => {
  const { mkdtempSync, readFileSync, writeFileSync } = require('node:fs'), { tmpdir } = require('node:os'), { join } = require('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'pm-alone-'));
  const profile = JSON.parse(readFileSync(join(process.cwd(), 'pm-profile.example.json'), 'utf8'));
  profile.deployment.exchangeUrl = '';
  writeFileSync(join(dir, 'pm.json'), JSON.stringify(profile));
  process.env.RUPERT_PM_PROFILE = join(dir, 'pm.json');
  return dir;
});
const fake = vi.hoisted(() => ({ docs: new Map<string, any>(), chat: vi.fn(async () => ({})), jobs: [] as any[] }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
// One level below src/firestore/admin: PM's alarms import that at the same moment, and Vitest then gives some of them the real one.
vi.mock('firebase-admin', () => {
  const ref = (path: string) => ({ path, get: async () => ({ exists: fake.docs.has(path), data: () => fake.docs.get(path) }), set: async (v: any) => { fake.docs.set(path, { ...fake.docs.get(path), ...v }); } });
  const none = { exists: false, empty: true, size: 0, docs: [], data: () => undefined };
  const query: any = { where: () => query, orderBy: () => query, limit: () => query, get: async () => none };
  const db = { doc: ref, collection: (name: string) => ({ ...query, doc: (id: string) => ref(`${name}/${id}`) }), runTransaction: async (fn: any) => fn({ get: (r: any) => r.get(), set: (r: any, v: any) => r.set(v) }) };
  const at = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
  const firestore = Object.assign(() => db, { Timestamp: { now: () => at(Date.now()), fromDate: (d: Date) => at(d.getTime()) }, FieldValue: { serverTimestamp: () => at(Date.now()) } });
  return { apps: [1], initializeApp: () => {}, firestore, default: { apps: [1], firestore } };
});
vi.mock('googleapis', () => ({ google: { auth: { GoogleAuth: class {}, OAuth2: class {} }, chat: () => ({ spaces: { messages: { create: fake.chat } } }) } }));
vi.mock('../src/firestore/db', async (original) => ({ ...await original<object>(), appendChatHistory: vi.fn(async () => {}), getWatchState: vi.fn(async () => null) }));
vi.mock('../src/platform/jobs', async (original) => ({ ...await original<object>(), jobParts: async () => fake.jobs }));

import { rmSync } from 'node:fs';
import * as logger from 'firebase-functions/logger';
import { budgetAlert } from '../src/digest/escalation-detector';
import { emitAgentStatusSummary } from '../src/exchange/emitter';
import { sendSystemAlert } from '../src/gchat/notify';
import { monitorPmHealth } from '../src/platform/health';
import { buildAndPostWorkWeekUpdate } from '../src/swarm/exchange-client';

const network = vi.fn(async (_url: string, _init?: any) => new Response('{}'));
const posted = () => fake.chat.mock.calls.map(([m]: any) => m.requestBody.text as string);
beforeEach(() => {
  vi.clearAllMocks(); fake.docs.clear(); fake.jobs = [];
  vi.stubGlobal('fetch', network);
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', 'spaces/fixture'); vi.stubEnv('GCHAT_SPACE_NAME', 'spaces/fixture');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('the functions', () => {
  it('none waits for the Exchange, and none binds a secret only an Exchange has', async () => {
    const index = (await import('../src/index')) as unknown as Record<string, { __endpoint?: { secretEnvironmentVariables?: { key: string }[] } }>;
    const functions = Object.entries(index).filter(([, f]) => f?.__endpoint);
    expect(functions.length).toBeGreaterThan(60);
    for (const gone of ['swarmScheduling', 'exchangeKeyRotation', 'pmAnalytics']) expect(index[gone]).toBeUndefined();
    const bound = functions.flatMap(([, f]) => (f.__endpoint!.secretEnvironmentVariables ?? []).map((s) => s.key));
    expect(bound).toContain('CLICKUP_API_TOKEN');
    expect(bound.filter((s) => /SWARM/.test(s))).toEqual([]);
  }, 60_000);
});

describe('trouble', () => {
  it('is told in the operator\'s chat, and nothing tries the Exchange', async () => {
    await sendSystemAlert('Gmail sign-in refused', 'Sign in again.', 'critical');
    expect(posted()).toEqual(['🔴 *Gmail sign-in refused*\nSign in again.']);
    await budgetAlert(97);
    expect(posted()[1]).toContain('budget burn at 97.0%');
    expect(network).not.toHaveBeenCalled();
  });

  it('goes to the webhook when no chat space takes it, and is logged when neither does', async () => {
    fake.chat.mockRejectedValue(new Error('403'));
    vi.stubEnv('GCHAT_WEBHOOK_URL', 'https://chat.googleapis.com/v1/spaces/x/messages?key=fixture');
    await sendSystemAlert('Mail stopped', 'No watch.');
    expect(network).toHaveBeenCalledTimes(1);
    expect(JSON.parse(network.mock.calls[0]![1].body)).toEqual({ text: '⚠️ *Mail stopped*\nNo watch.' });
    vi.stubEnv('GCHAT_WEBHOOK_URL', '');
    await sendSystemAlert('Mail stopped', 'No watch.');
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(expect.stringContaining('not delivered'), expect.objectContaining({ title: 'Mail stopped' }));
    fake.chat.mockResolvedValue({});
  });

  it('includes a scheduled job that broke, which Life would otherwise tell', async () => {
    fake.jobs = [{ id: 'job:syncClickUpTasks', category: 'service', status: 'red', detail: 'Failed 5m ago: HTTP 403', checkedAt: '' }];
    for (let i = 0; i < 3; i++) await monitorPmHealth();
    expect(posted().filter((t) => t.includes('syncClickUpTasks'))).toHaveLength(1);
    fake.jobs = [{ ...fake.jobs[0], status: 'green', detail: 'Ran 1m ago' }];
    await monitorPmHealth();
    expect(posted().filter((t) => t.includes('recovered — job:syncClickUpTasks'))).toHaveLength(1);
  });
});

describe('his health and reports', () => {
  it('have no row for the Exchange, and no report is sent, tried again or queued', async () => {
    const ids = (await monitorPmHealth()).components.map((c) => c.id);
    expect(ids).toContain('gmail_watch');
    expect(ids.filter((id) => /swarm_(exchange|auth)/.test(id))).toEqual([]);
    network.mockClear();
    await emitAgentStatusSummary({} as any);
    await buildAndPostWorkWeekUpdate();
    expect(network).not.toHaveBeenCalled();
    expect([...fake.docs.keys()].filter((k) => k.startsWith('swarm/'))).toEqual([]);
  });
});
