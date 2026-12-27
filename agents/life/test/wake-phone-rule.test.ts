import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store: Record<string, Record<string, any>> = {};
const col = (name: string) => (store[name] ??= {});
vi.mock('../src/firestore/admin', () => ({
  db: {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => ({ exists: id in col(name), data: () => col(name)[id] }),
        set: async (v: any, o?: any) => { col(name)[id] = o?.merge ? { ...(col(name)[id] ?? {}), ...v } : v; },
      }),
      where: () => ({ limit: () => ({ get: async () => ({ empty: true, docs: [] }) }) }),
    }),
  },
  admin: {},
}));
const claims = new Set<string>();
vi.mock('../src/firestore/db', () => ({ claimOperation: vi.fn(async (op: string, key: string) => (claims.has(op + key) ? false : (claims.add(op + key), true))) }));
const queued: any[] = [];
vi.mock('../src/brain/queue', () => ({ writeQueueItem: vi.fn(async (item: any) => { queued.push(item); }) }));
vi.mock('../src/brain/lanes', () => ({ wakeItemId: (d: string) => `wake-${d}` }));
vi.mock('../src/ingest/refresh', () => ({ refreshDay: vi.fn(async () => {}) }));
vi.mock('./../src/signals/outputs', () => ({ publishSignalOutput: vi.fn(async () => {}) }));

import { checkWakeSettled, phoneStepsSince, wakeFires, isPhoneOrigin, type StepRecord } from '../src/signals/wake';

const PHONE = 'com.android.healthconnect.phone.fixture';
const RING  = 'com.ultrahuman.android';
const rec = (origin: string, startEt: string, endEt: string, count: number): StepRecord =>
  ({ origin, start: `${startEt}-04:00`, end: `${endEt}-04:00`, count });
const D = '2015-10-30';
const sleep = { sessionDate: D, startTime: '2015-10-30T02:37:00Z', endTime: '2015-10-30T10:10:00Z', totalDurationMinutes: 453 };

async function sync(records: StepRecord[]) {
  col('phoneStepRecords')[D] = { sessionDate: D, records };
  return checkWakeSettled(D, new Date().toISOString());
}

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  claims.clear(); queued.length = 0;
  col('sleepSessions')[D] = { ...sleep };
});

describe('Reset after two hours of sleep', () => {
  it('steps from staying up past midnight never count — phone steps before sleep start + 2h are zeroed', async () => {
    const r = await sync([rec(PHONE, '2015-10-29T23:30:00', '2015-10-29T23:45:00', 400), rec(PHONE, '2015-10-30T00:20:00', '2015-10-30T00:30:00', 54)]);
    expect(r.detected).toBe(false);
  });
  it('a phone record straddling the reset counts only for the part after it', () => {
    const resetAt = new Date('2015-10-30T00:37:00-04:00').getTime();
    expect(phoneStepsSince([rec(PHONE, '2015-10-30T00:35:00', '2015-10-30T00:40:00', 50)], [PHONE], resetAt)).toBe(30);
  });
  it('no fire before he has been asleep 2h (a 40-min lie-down never arms, even walking with the phone)', async () => {
    col('sleepSessions')[D] = { ...sleep, totalDurationMinutes: 40 };
    expect((await sync([rec(PHONE, '2015-10-30T07:15:00', '2015-10-30T07:20:00', 300)])).detected).toBe(false);
  });
});

describe('"Then count to 10" — "10 steps on the PHONE"', () => {
  it('9 phone steps after the reset: not yet', async () => {
    expect((await sync([rec(PHONE, '2015-10-30T07:15:00', '2015-10-30T07:20:00', 9)])).detected).toBe(false);
  });
  it('10 phone steps after the reset: FIRE', async () => {
    expect((await sync([rec(PHONE, '2015-10-30T07:15:00', '2015-10-30T07:20:00', 10)])).detected).toBe(true);
  });
  it('phone steps add up across records (4 + 6 = 10 fires)', async () => {
    expect((await sync([rec(PHONE, '2015-10-30T07:15:00', '2015-10-30T07:20:00', 4), rec(PHONE, '2015-10-30T07:20:00', '2015-10-30T07:25:00', 6)])).detected).toBe(true);
  });
  it('fires once per night', async () => {
    const recs = [rec(PHONE, '2015-10-30T07:15:00', '2015-10-30T07:20:00', 50)];
    expect((await sync(recs)).detected).toBe(true);
    expect((await sync([...recs, rec(PHONE, '2015-10-30T07:20:00', '2015-10-30T07:25:00', 80)])).detected).toBe(false);
    expect(queued).toHaveLength(1);
  });
});

describe('ring steps never count', () => {
  it('a 3 AM walk on the ring (40 steps) does not fire', async () => {
    expect((await sync([rec(RING, '2015-10-30T03:02:00', '2015-10-30T03:05:00', 40)])).detected).toBe(false);
  });
  it('the ring\'s overnight steps landing at its morning sync do not fire (the 10-30 6:31 AM regression)', async () => {
    expect((await sync([rec(RING, '2015-10-30T03:00:00', '2015-10-30T03:05:00', 22), rec(RING, '2015-10-30T06:15:00', '2015-10-30T06:20:00', 38)])).detected).toBe(false);
  });
  it('ring-only walking does not fire', async () => {
    expect((await sync([rec(RING, '2015-10-30T06:40:00', '2015-10-30T06:45:00', 35)])).detected).toBe(false);
  });
  it('only the phone\'s own pedometer counts; the ring, Samsung Health and Fit never do', () => {
    expect(isPhoneOrigin(PHONE)).toBe(true);
    for (const other of [RING, 'com.sec.android.app.shealth', 'com.google.android.apps.fitness', 'com.android.healthconnect.phoneX']) expect(isPhoneOrigin(other)).toBe(false);
  });
  it('Samsung Health\'s whole-day total (one record from midnight, 720) never fires it', async () => {
    expect((await sync([rec('com.sec.android.app.shealth', '2015-10-30T00:00:00', '2015-10-30T07:00:00', 720)])).detected).toBe(false);
  });
});

describe('replay — the morning of 2015-10-30, sync by sync', () => {
  const ring = [rec(RING, '2015-10-30T03:00:00', '2015-10-30T03:05:00', 24), rec(RING, '2015-10-30T06:05:00', '2015-10-30T06:10:00', 36)];
  it('6:30 — the ring\'s 54 overnight steps arrive: no fire (the old gate fired here, in bed)', async () => {
    expect((await sync(ring)).detected).toBe(false);
  });
  it('6:45 / 7:00 — still in bed, nothing new on the phone: no fire', async () => {
    expect((await sync(ring)).detected).toBe(false);
    expect((await sync([...ring, rec(RING, '2015-10-30T06:50:00', '2015-10-30T06:55:00', 12)])).detected).toBe(false);
  });
  it('7:30 — up and walking with the phone: FIRE, once', async () => {
    const up = [...ring, rec(PHONE, '2015-10-30T07:15:00', '2015-10-30T07:20:00', 70), rec(PHONE, '2015-10-30T07:20:00', '2015-10-30T07:25:00', 66)];
    const r = await sync(up);
    expect(r.detected).toBe(true);
    expect(queued[0].payload).toMatchObject({ event: 'wake_detected', sessionDate: D, steps: 136 });
  });
});

describe('replay — 2015-10-30 synthetic Health Connect data (bridge stepsByOriginHour, hourly)', () => {
  const night = [
    rec(PHONE, '2015-10-29T21:00:00', '2015-10-29T22:00:00', 45), rec(PHONE, '2015-10-29T22:00:00', '2015-10-29T23:00:00', 16),
    rec(RING, '2015-10-30T00:00:00', '2015-10-30T00:05:00', 54), rec('com.sec.android.app.shealth', '2015-10-30T00:00:00', '2015-10-30T06:30:00', 54),
  ];
  it('6:30 — in bed: the ring\'s 54 and Samsung Health\'s total are there, the phone has 0 since the reset → no fire', async () => {
    expect((await sync(night)).detected).toBe(false);
  });
  it('7 AM hour — 240 phone steps → FIRE', async () => {
    expect((await sync([...night, rec(PHONE, '2015-10-30T07:00:00', '2015-10-30T08:00:00', 240)])).detected).toBe(true);
  });
});

describe('the rule is the whole rule', () => {
  it('wakeFires is phone steps since the reset ≥ the floor, nothing else', () => {
    expect(wakeFires({ phoneStepsSinceReset: 10, floor: 10 })).toBe(true);
    expect(wakeFires({ phoneStepsSinceReset: 9, floor: 10 })).toBe(false);
  });
});
