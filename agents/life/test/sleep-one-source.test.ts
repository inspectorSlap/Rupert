import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store: Record<string, Record<string, any>> = {};
const refreshed: string[] = [];
vi.mock('../src/ingest/refresh', () => ({ refreshDay: vi.fn(async (d: string) => { refreshed.push(d); }), DAILY_METRIC_SIGNALS: [] }));
vi.mock('../src/firestore/admin', () => {
  const ref = (col: string, id: string) => ({ col, id });
  const snapOf = (r: { col: string; id: string }) => {
    const data = store[`${r.col}/${r.id}`];
    return { exists: !!data, data: () => data, get: (f: string) => data?.[f] };
  };
  const set = (r: { col: string; id: string }, v: Record<string, any>, o?: { merge?: boolean }) => {
    const k = `${r.col}/${r.id}`;
    store[k] = o?.merge ? { ...(store[k] ?? {}), ...v } : { ...v };
  };
  return {
    admin: { firestore: { Timestamp: { now: () => ({ toMillis: () => 0 }) } } },
    db: {
      collection: (col: string) => ({
        doc: (id: string) => { const r = ref(col, id); return { ...r, get: async () => snapOf(r), set: async (v: any, o?: any) => set(r, v, o) }; },
        where: () => ({ limit: () => ({ get: async () => { const d = store['scripts/sleep-quality']; return { empty: !d, docs: d ? [{ data: () => d }] : [] }; } }) }),
      }),
      runTransaction: async (fn: (tx: any) => Promise<any>) => fn({ get: async (r: any) => snapOf(r), set }),
    },
  };
});

import { saveHealthConnectSleep, withHealthConnectSleep } from '../src/ingest/health-store';
import { saveNight } from '../src/ingest/sleep-source';

const RING_NIGHT = {
  sessionDate: '2015-11-29', source: 'ultrahuman', startTime: '2015-11-29T06:06:29Z', endTime: '2015-11-29T12:59:00Z',
  totalDurationMinutes: 399, wakeConfirmedAt: '2015-11-29T13:30:25Z', wakeConfirmedEnd: '2015-11-29T12:59:00Z',
};
const HC_RING_DETECTION = { startTime: '2015-11-29T04:57:00Z', endTime: '2015-11-29T12:59:00Z', totalDurationMinutes: 482, sleepScore: 0, stages: [] };

beforeEach(() => { for (const k of Object.keys(store)) delete store[k]; refreshed.length = 0; });

describe('the bridge never writes the night', () => {
  it('11-29: a different-start Health Connect copy leaves the ring\'s start, end, duration and wake stamp untouched', async () => {
    store['sleepSessions/2015-11-29'] = { ...RING_NIGHT };
    await saveHealthConnectSleep('2015-11-29', HC_RING_DETECTION);
    const doc = store['sleepSessions/2015-11-29'];
    expect(doc).toMatchObject(RING_NIGHT);
    expect(doc.healthConnectSessions).toEqual([{ startTime: '2015-11-29T04:57:00Z', endTime: '2015-11-29T12:59:00Z', totalDurationMinutes: 482 }]);
    expect(refreshed).toEqual(['2015-11-29']);
  });

  it('no ring night yet → nothing written (the bridge never makes a night up)', async () => {
    await saveHealthConnectSleep('2015-11-29', HC_RING_DETECTION);
    expect(store['sleepSessions/2015-11-29']).toBeUndefined();
    expect(refreshed).toEqual([]);
  });

  it('the same copy re-sent every sync changes nothing and re-derives nothing', async () => {
    store['sleepSessions/2015-11-29'] = { ...RING_NIGHT };
    await saveHealthConnectSleep('2015-11-29', HC_RING_DETECTION);
    await saveHealthConnectSleep('2015-11-29', HC_RING_DETECTION);
    expect(store['sleepSessions/2015-11-29'].healthConnectSessions).toHaveLength(1);
    expect(refreshed).toEqual(['2015-11-29']);
  });
});

describe('the phone is the chosen sleep source', () => {
  const stage = (type: string, startTime: string, endTime: string) => ({ type, startTime, endTime });
  const night = { startTime: '2015-11-29T04:00:00Z', endTime: '2015-11-29T12:00:00Z', totalDurationMinutes: 480, sleepScore: 0, stages: [
    stage('LIGHT_SLEEP', '2015-11-29T04:00:00Z', '2015-11-29T08:00:00Z'), stage('DEEP_SLEEP', '2015-11-29T08:00:00Z', '2015-11-29T10:00:00Z'),
    stage('AWAKE', '2015-11-29T10:00:00Z', '2015-11-29T10:30:00Z'), stage('REM', '2015-11-29T10:30:00Z', '2015-11-29T12:00:00Z')] };
  beforeEach(() => { store['scripts/sleep-quality'] = { config: { sleepSource: 'phone' } }; });

  it('its sleep is the night, awake time is not sleep, and a missing score is null', async () => {
    await saveHealthConnectSleep('2015-11-29', night);
    expect(store['sleepSessions/2015-11-29']).toMatchObject({ source: 'phone', sessionDate: '2015-11-29', totalDurationMinutes: 450, timeInBedMinutes: 480,
      deepMinutes: 120, remMinutes: 90, lightMinutes: 240, sleepScore: null });
    expect(refreshed).toEqual(['2015-11-29']);
  });
  it('a sleep without stages keeps its length and says nothing about stages', async () => {
    await saveHealthConnectSleep('2015-11-29', { ...night, stages: [] });
    expect(store['sleepSessions/2015-11-29']).toMatchObject({ totalDurationMinutes: 480, deepMinutes: null, remMinutes: null, efficiencyPct: null });
  });
  it('a nap never replaces the night, and the night replaces a nap', async () => {
    const nap = { startTime: '2015-11-29T18:00:00Z', endTime: '2015-11-29T18:40:00Z', totalDurationMinutes: 40, stages: [] };
    await saveHealthConnectSleep('2015-11-29', nap);
    await saveHealthConnectSleep('2015-11-29', night);
    await saveHealthConnectSleep('2015-11-29', nap);
    expect(store['sleepSessions/2015-11-29'].endTime).toBe(night.endTime);
  });
  it('the ring no longer writes the night, so two devices never mix', async () => {
    expect(await saveNight('ultrahuman', '2015-11-29', RING_NIGHT)).toBe(false);
    expect(store['sleepSessions/2015-11-29']).toBeUndefined();
  });
});

describe('withHealthConnectSleep', () => {
  it('a copy whose end grew replaces the one with the same start; a different start is kept beside it', () => {
    const a = { startTime: '2015-11-29T04:57:00Z', endTime: '2015-11-29T12:30:00Z', totalDurationMinutes: 453 };
    const grown = { ...a, endTime: '2015-11-29T12:59:00Z', totalDurationMinutes: 482 };
    const edited = { startTime: '2015-11-29T06:06:29Z', endTime: '2015-11-29T12:59:00Z', totalDurationMinutes: 412 };
    expect(withHealthConnectSleep([a], grown)).toEqual([grown]);
    expect(withHealthConnectSleep([grown], edited)).toEqual([grown, edited]);
    expect(withHealthConnectSleep([grown], grown)).toBeNull();
  });
});
