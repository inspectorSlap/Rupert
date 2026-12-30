/** Life with no Exchange: one empty address, and he works alone without trying, failing or complaining. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/profile/settings', async () => ({ settings: { ...(await import('../src/profile/defaults.json')).default, exchangeUrl: '' } }));
const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(async () => ({})) }));

import { toolsFor } from '../src/chat/rupert';
import { deliver } from '../src/comms/deliver';
import { ALL_SECRETS } from '../src/config';
import { emitAgentStatusSummary, emitStateOverride } from '../src/exchange/emitter';
import { readSwarmState } from '../src/exchange/state';
import { sendCommand } from '../src/exchange/se-client';
import { COL } from '../src/firestore/collections';
import { getOttoSchedule } from '../src/otto/admin-client';
import { settings } from '../src/profile/settings';
import { lifeComponents, lifeExtras } from '../src/swarm/health-components';
import { announceSkillUpdate } from '../src/voices/publisher';
import { SignalReader } from '../src/signals/reader';

const network = vi.fn();
const stored = (collection: string) => fake.current.db._store.get(collection);
beforeEach(() => { fake.current.db._store.clear(); vi.clearAllMocks(); vi.stubGlobal('fetch', network); });
afterEach(() => vi.unstubAllGlobals());

const status = (over = {}) => ({
  sourceAgent: 'rupert_life', periodStart: new Date(Date.now() - 15 * 60_000).toISOString(), periodEnd: new Date().toISOString(), health: 'green' as const,
  components: [{ id: 'lens', category: 'connection', status: 'green' as const, detail: 'Lens: up', checkedAt: new Date().toISOString() }], exchange: undefined,
  autoActionsCount: 0, pendingItemsCount: 0, recentEscalationCandidates: 0, recentQualityFailures: 0, budgetBurnPct: 0, ...over,
});

describe('the functions', () => {
  it('none waits for the Exchange, and none binds a secret only an Exchange has', async () => {
    const index = (await import('../src/index')) as unknown as Record<string, { __endpoint?: { secretEnvironmentVariables?: { key: string }[] } }>;
    const functions = Object.entries(index).filter(([, f]) => f?.__endpoint);
    expect(functions.length).toBeGreaterThan(70);
    for (const gone of ['swarmSignal', 'exchangeKeyRotation', 'lifeHeartbeatWatchdog', 'lifePmCompute']) expect(index[gone]).toBeUndefined();
    const bound = functions.flatMap(([, f]) => (f.__endpoint!.secretEnvironmentVariables ?? []).map((s) => s.key));
    expect(bound).toContain('BRIDGE_APP_SECRET');
    expect(bound.filter((s) => /SWARM/.test(s))).toEqual([]);
    expect(ALL_SECRETS).toEqual(['BRIDGE_APP_SECRET']);
  }, 60_000);
});

describe('his own status', () => {
  it('goes straight to his health page: nothing is posted, tried again or alarmed', async () => {
    await emitAgentStatusSummary(status());
    await emitAgentStatusSummary(status());
    expect(network).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    const agents = (await SignalReader.current('workload'))!.value.agents as Record<string, any>;
    expect(Object.keys(agents)).toEqual(['rupert_life']);
    expect(agents.rupert_life).toMatchObject({ sequenceNumber: 2, health: 'green' });
    expect(stored(COL.exchangeChecks)).toBeUndefined();
  });

  it('forgets agents from an Exchange that is gone, so none reads as silent', async () => {
    await fake.current.db.collection(COL.signalOutputs).doc('workload').set({ current: { value: { agents: { rupert_pm: { generatedAt: '2026-01-01T00:00:00Z' } } } } });
    await emitAgentStatusSummary(status());
    expect(Object.keys((await SignalReader.current('workload'))!.value.agents!)).toEqual(['rupert_life']);
  });

  it('has no row for the Exchange, and the public status is not sent', async () => {
    expect((await lifeComponents()).map((c) => c.id)).not.toContain('exchange');
    expect((await lifeExtras()).exchange).toBeNull();
    expect(await emitStateOverride('public-status', {})).toBe(false);
    expect(await readSwarmState()).toEqual({ status: 200, data: { state: null } });
    expect(network.mock.calls.filter(([url]) => String(url).includes('postCommand') || String(url).includes('getState'))).toEqual([]);
  });
});

describe('what needs another agent', () => {
  it('is not offered in chat, and the rest is', () => {
    const names = toolsFor('dashboard').map((t) => t.name);
    for (const gone of ['request_meeting', 'get_work_context', 'get_work_alerts', 'create_work_ticket', 'clickup_get_task', 'clickup_get_many_tasks', 'clickup_query_tasks',
      'household_note', 'otto_get_schedule', 'otto_set_day', 'otto_set_occurrence', 'otto_set_windows', settings.childMessageTool, 'school_mail', 'home_groceries', 'home_recipes']) expect(names).not.toContain(gone);
    for (const kept of ['get_health', 'get_personal_calendar', 'run_inline_python', 'set_reminder', 'self_spec']) expect(names).toContain(kept);
  });

  it('says plainly why, and asks nobody', async () => {
    await expect(sendCommand('CLICKUP_QUERY', {}, { to: 'rupert-pm' })).rejects.toThrow("This installation has no Exchange, so Life works alone and can't reach rupert-pm");
    await expect(getOttoSchedule()).rejects.toThrow("Otto isn't part of this Rupert");
    await announceSkillUpdate('voice', 'professional', 'gs://x/y.md');
    expect(network).not.toHaveBeenCalled();
  });
});
