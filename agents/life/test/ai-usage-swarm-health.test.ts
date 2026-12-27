import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});

import { ingestAiUsage } from '../src/ingest/ai-usage';
import { feedComponent, CRITICAL_FEEDS, type HealthStatus } from '../src/swarm/health-components';
import { SignalReader } from '../src/signals/reader';
import { RAW } from '../src/signals/raw-collections';

const H = 3_600_000;
const feedOf = async () => (await SignalReader.feedHealth()).find(f => f.adapterId === 'ai-usage')!;
const ageHours = (hours: number) => fake.current.admin.firestore.Timestamp.fromDate(new Date(Date.now() - hours * H));
const postedAgo = (hours: number) => fake.current.db.collection(RAW.adapterState).doc('ai-usage')
  .set({ lastPoll: { status: 'ok', count: 1, error: null, at: ageHours(hours), everyMin: 120 } }, { merge: true });

describe('the Claude plan feed in swarm health', () => {
  beforeEach(() => fake.current.db._store.clear());

  it('is not a critical feed, and is labelled', async () => {
    expect(CRITICAL_FEEDS.has('ai-usage')).toBe(false);
    await ingestAiUsage({ checkIn: { status: 'ok' } });
    const c = feedComponent(await feedOf(), Date.now());
    expect(c.detail).toMatch(/^Claude plan usage feed/);
  });

  it('a fresh post stays green, even when the check-in reported a failure', async () => {
    await ingestAiUsage({ checkIn: { status: 'Not signed in: error' } });
    expect(feedComponent(await feedOf(), Date.now()).status).toBe<HealthStatus>('green');
  });

  it('green within 24 h of the last post, yellow past it', async () => {
    await postedAgo(23);
    expect(feedComponent(await feedOf(), Date.now()).status).toBe<HealthStatus>('green');
    await postedAgo(25);
    expect(feedComponent(await feedOf(), Date.now()).status).toBe<HealthStatus>('yellow');
  });

  it('never red, whatever the age or the poll status', () => {
    const now = Date.now();
    const base = { adapterId: 'ai-usage', error: null, everyMin: 120 };
    const old = new Date(now - 30 * 24 * H).toISOString();
    expect(feedComponent({ ...base, status: 'ok', at: old }, now).status).toBe<HealthStatus>('yellow');
    expect(feedComponent({ ...base, status: 'error', at: old, error: 'boom' }, now).status).toBe<HealthStatus>('yellow');
    expect(feedComponent({ ...base, status: 'ok', at: null }, now).status).toBe<HealthStatus>('yellow');
  });
});
