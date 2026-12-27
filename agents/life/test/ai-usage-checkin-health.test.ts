import './fixtures/profile';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(async () => ({})) }));

import { ingestAiUsage } from '../src/ingest/ai-usage';
import { feedComponent, type HealthStatus } from '../src/swarm/health-components';
import { alarmStep, runAlarms, CONFIRM_RED, type AlarmState } from '../src/swarm/health-alarm';
import { deliver } from '../src/comms/deliver';
import { SignalReader } from '../src/signals/reader';
import { COL } from '../src/firestore/collections';

const NOW = Date.parse('2026-11-16T12:00:00Z');
const MIN = 60_000;
const minsAgo = (m: number) => new Date(NOW - m * MIN).toISOString();
const STALE_MIN = 24 * 60;

const windows = (...pcts: number[]) => pcts.map((percentUsed, i) => ({ label: `window ${i + 1}`, percentUsed, resetsAt: '2026-11-16T15:00:00Z' }));
const plainReading = (...pcts: number[]) => ({ plan: { windows: windows(...pcts) } });
const extraReading = (...pcts: number[]) => ({ plan: { plan: 'max', windows: windows(...pcts), extraUsage: { enabled: true, percentUsed: 5, spent: 1.5, monthlyLimit: 20, currency: 'USD' } } });

const signalDoc = async () => (await fake.current.db.collection(COL.signalOutputs).doc('ai-usage').get()).data();
const feedOf = async () => (await SignalReader.feedHealth()).find(f => f.adapterId === 'ai-usage')!;

async function postAt(minsBefore: number, body: unknown): Promise<void> {
  vi.setSystemTime(NOW - minsBefore * MIN);
  await ingestAiUsage(body);
  vi.setSystemTime(NOW);
}

beforeEach(() => {
  fake.current.db._store.clear();
  vi.mocked(deliver).mockClear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('ai-usage: a reading and a check-in never corrupt each other (T5)', () => {
  it('reading → check-in → reading keeps each reading exactly, and the check-in is never merged in', async () => {
    await ingestAiUsage(extraReading(42, 10, 7));
    const afterA = (await signalDoc())!.current.value;
    expect(afterA.plan).toBe('max');
    expect(afterA.windows.map((w: any) => [w.label, w.percentUsed])).toEqual([['window 1', 42], ['window 2', 10], ['window 3', 7]]);
    expect(afterA.extraUsage).toMatchObject({ enabled: true, percentUsed: 5, spent: 1.5, monthlyLimit: 20, currency: 'USD' });

    await ingestAiUsage({ checkIn: { status: 'not signed in' } });
    const midDoc = (await signalDoc())!;
    expect(midDoc.current.value).toEqual(afterA);
    expect(midDoc.lastCheckIn.status).toBe('not signed in');

    await ingestAiUsage(plainReading(80));
    const doc = (await signalDoc())!;
    expect(doc.current.value.plan).toBeNull();
    expect(doc.current.value.windows.map((w: any) => [w.label, w.percentUsed])).toEqual([['window 1', 80]]);
    expect(doc.current.value.extraUsage).toBeNull();
    expect(doc.lastCheckIn.status).toBe('not signed in');
  });

  it('a second reading after a check-in has no fields left over from the first reading', async () => {
    await ingestAiUsage(extraReading(42, 10));
    await ingestAiUsage({ checkIn: { status: 'checked' } });
    await ingestAiUsage(plainReading(5));
    const value = (await signalDoc())!.current.value;
    expect(Object.keys(value).sort()).toEqual(['capturedAt', 'extraUsage', 'plan', 'windows']);
    expect(value.extraUsage).toBeNull();
    expect(value.plan).toBeNull();
    expect(value.windows).toHaveLength(1);
  });
});

describe('ai-usage feed staleness follows the newest post, check-in or reading, against 24 h (T6)', () => {
  it('green while the newest post is under 24 h old, yellow once it is over', async () => {
    await postAt(23 * 60, plainReading(42));
    expect(feedComponent(await feedOf(), NOW).status).toBe<HealthStatus>('green');
    await postAt(25 * 60, plainReading(42));
    expect(feedComponent(await feedOf(), NOW).status).toBe<HealthStatus>('yellow');
  });

  it('exactly 24 h is still green; one minute past it is not', async () => {
    await postAt(STALE_MIN, plainReading(42));
    expect(feedComponent(await feedOf(), NOW).status).toBe<HealthStatus>('green');
    await postAt(STALE_MIN + 1, plainReading(42));
    expect(feedComponent(await feedOf(), NOW).status).toBe<HealthStatus>('yellow');
  });

  it('a check-in is a post: it keeps the feed green when the last reading is over 24 h old', async () => {
    await postAt(30 * 60, plainReading(42));
    await postAt(60, { checkIn: { status: 'not signed in' } });
    expect(feedComponent(await feedOf(), NOW).status).toBe<HealthStatus>('green');
  });

  it('a reading is a post: it keeps the feed green when the last check-in is over 24 h old', async () => {
    await postAt(30 * 60, { checkIn: { status: 'not signed in' } });
    await postAt(60, plainReading(42));
    expect(feedComponent(await feedOf(), NOW).status).toBe<HealthStatus>('green');
  });

  it('is not judged on the feed cadence: a post 7 h old (past 3× its 120-min cadence) is still green', async () => {
    await postAt(7 * 60, plainReading(42));
    const f = await feedOf();
    expect(f.everyMin).toBe(120);
    expect(feedComponent(f, NOW).status).toBe<HealthStatus>('green');
  });

  it('never posted is stale', () => {
    const c = feedComponent({ adapterId: 'ai-usage', status: 'ok', error: null, at: null, everyMin: null }, NOW);
    expect(c.status).toBe<HealthStatus>('yellow');
  });
});

describe('ai-usage feed can never page: it is never red, and the alarm never alerts (T7)', () => {
  const statuses = [
    { status: 'ok', error: null },
    { status: 'empty', error: null },
    { status: 'error', error: 'boom' },
  ] as const;
  const sweep: (number | null)[] = [null, ...Array.from({ length: 30 * 24 * 2 + 1 }, (_, i) => i * 30)];
  const components = sweep.flatMap(m => statuses.map(s => feedComponent({ adapterId: 'ai-usage', ...s, at: m == null ? null : minsAgo(m), everyMin: 120 }, NOW)));

  it('no age from 0 minutes to 30 days, and no poll status, ever yields red', () => {
    const seen = new Set<HealthStatus>(components.map(c => c.status));
    expect(seen).toEqual(new Set<HealthStatus>(['green', 'yellow']));
  });

  it(`CONFIRM_RED consecutive checks of every swept status never return 'alert'`, () => {
    let state: AlarmState | null = null;
    for (const c of components) {
      for (let i = 0; i < CONFIRM_RED; i++) {
        const r = alarmStep(state, c.status === 'red', c.status === 'green');
        expect(r.action).not.toBe('alert');
        state = r.next;
      }
    }
    expect(state!.state).toBe('ok');
  });

  it('the real alarm run never opens an incident or pushes for the feed', async () => {
    for (const c of components) for (let i = 0; i < CONFIRM_RED + 1; i++) await runAlarms('rupert_life', [c]);
    expect(deliver).not.toHaveBeenCalled();
    expect(fake.current.db._store.get(COL.swarmIncidents)?.size ?? 0).toBe(0);
  });
});

describe('a check-in is a green ai-usage feed regardless of its status text (T8)', () => {
  it.each(['Not signed in: error', 'ok', 'Rate limited (429)', 'red alert', ''])('status text %j', async (text) => {
    await ingestAiUsage({ checkIn: { status: text } });
    const f = await feedOf();
    expect((await signalDoc())!.lastCheckIn.status).toBe(text);
    expect(f.status).toBe('ok');
    expect(f.at).toBe(new Date(NOW).toISOString());
    expect(feedComponent(f, NOW).status).toBe<HealthStatus>('green');
  });
});
