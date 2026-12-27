import './fixtures/profile';
import { readFileSync } from 'node:fs';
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
      where: () => ({ limit: () => ({ get: async () => { const d = col('scripts').wake; return { empty: !d, docs: d ? [{ data: () => d }] : [] }; } }) }),
      orderBy: () => ({ limit: (n: number) => ({ get: async () => ({ docs: Object.keys(col(name)).sort().reverse().slice(0, n).map(id => ({ id, data: () => col(name)[id] })) }) }) }),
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
const published: any[] = [];
vi.mock('../src/signals/outputs', () => ({ publishSignalOutput: vi.fn(async (...a: any[]) => { published.push(a); }) }));
const posts: any[] = [];
vi.mock('../src/comms/life-posts', () => ({ post: vi.fn(async (p: any) => { posts.push(p); }), sleepPost: (d: string) => ({ d }) }));
const now: Record<string, any> = {};
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: async (s: string) => (now[s] ? { value: now[s] } : null) } }));

import { checkWakeSettled, sweepWakeSettle } from '../src/signals/wake';
import { WakeSource, WAKE_DEFAULTS, bindWakeSource, chosenWake, localMoment, wakeSettingsFrom, wakeSettingsProblem, wakeSources } from '../src/signals/wake-sources';
import { confirmedWake } from '../src/signals/confirmed-wake';
import { SLEEP_SOURCES } from '../src/ingest/sleep-source';

const D = '2015-06-10';
const at = (time: string, day = D) => new Date(localMoment(day, time)).toISOString();
const choose = (config: Record<string, unknown>) => { col('scripts').wake = { functionName: 'wake-detection', config }; };
const phone = (time: string, count: number) => ({ origin: 'com.android.healthconnect.phone.x', start: at(time), end: new Date(Date.parse(at(time)) + 60_000).toISOString(), count });

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  for (const k of Object.keys(now)) delete now[k];
  claims.clear(); queued.length = published.length = posts.length = 0;
});

describe('which source runs', () => {
  it('an installation that saved only the two old numbers keeps the rule it had, with its numbers', async () => {
    choose({ armSleepMinutes: 90, fireStepThreshold: 25 });
    const { source, settings: s } = await chosenWake();
    expect([source.id, s.armSleepMinutes, s.fireStepThreshold]).toEqual(['sleep-and-steps', 90, 25]);
  });
  it('a source that is not here (its add-on is gone) falls back to the default rule', async () => {
    choose({ wakeSource: 'smart-mattress' });
    expect((await chosenWake()).source.id).toBe('sleep-and-steps');
  });
  it('a value of the wrong kind is ignored', () => expect(wakeSettingsFrom({ fireStepThreshold: '10', wakeAt: 7 })).toEqual(WAKE_DEFAULTS));
});

describe('when a sleep has ended', () => {
  beforeEach(() => {
    choose({ wakeSource: 'sleep-ends', sleepEndedMinutes: 30 });
    col('sleepSessions')[D] = { sessionDate: D, source: 'phone', startTime: at('00:00'), endTime: at('07:00'), totalDurationMinutes: 420 };
  });
  it('waits until the sleep has been over for the time chosen, then fires once and stamps the night', async () => {
    expect((await checkWakeSettled(D, at('07:29'))).detected).toBe(false);
    expect((await sweepWakeSettle(at('07:30'))).filter(r => r.detected)).toHaveLength(1);
    expect((await checkWakeSettled(D, at('07:45'))).detected).toBe(false);
    expect(queued).toHaveLength(1);
    expect(col('sleepSessions')[D].wakeConfirmedEnd).toBe(at('07:00'));
  });
  it('a sleep that grew (back to bed) starts the wait again', async () => {
    col('sleepSessions')[D].endTime = at('08:00');
    expect((await checkWakeSettled(D, at('08:10'))).detected).toBe(false);
  });
  it('a nap never fires', async () => {
    col('sleepSessions')[D].totalDurationMinutes = 40;
    expect((await checkWakeSettled(D, at('09:00'))).detected).toBe(false);
  });
});

describe('first steps of the day', () => {
  beforeEach(() => choose({ wakeSource: 'first-steps', wakeEarliest: '05:00', fireStepThreshold: 10 }));
  it('steps before the chosen time never count; ten after it do, with no sleep record at all', async () => {
    col('phoneStepRecords')[D] = { records: [phone('03:00', 200)] };
    expect((await checkWakeSettled(D, at('05:30'))).detected).toBe(false);
    col('phoneStepRecords')[D].records.push(phone('06:10', 10));
    expect((await checkWakeSettled(D, at('06:15'))).detected).toBe(true);
    expect(queued[0].payload).toMatchObject({ event: 'wake_detected', sessionDate: D, source: 'first-steps', steps: 10 });
  });
  it('never makes a sleep record up, and posts no sleep', async () => {
    col('phoneStepRecords')[D] = { records: [phone('06:10', 10)] };
    await checkWakeSettled(D, at('06:15'));
    expect(col('sleepSessions')).toEqual({});
    expect(posts).toEqual([]);
    expect(published[0].slice(0, 2)).toEqual(['wake', D]);
  });
  it('yesterday\'s steps, sent late, start nothing', async () => {
    col('phoneStepRecords')[D] = { records: [phone('06:10', 50)] };
    expect((await checkWakeSettled(D, at('06:15', '2015-06-11'))).detected).toBe(false);
  });
});

describe('at a set time', () => {
  beforeEach(() => choose({ wakeSource: 'clock', wakeAt: '07:00' }));
  it('fires once, at the time chosen, with no device at all', async () => {
    expect((await sweepWakeSettle(at('06:59')))[0].detected).toBe(false);
    expect((await sweepWakeSettle(at('07:00')))[0].detected).toBe(true);
    expect((await sweepWakeSettle(at('07:15')))[0].detected).toBe(false);
    expect(queued).toHaveLength(1);
  });
  it('still comes after a short outage, and not when it is switched on in the evening', async () => {
    expect((await sweepWakeSettle(at('21:00')))[0].detected).toBe(false);
    expect((await sweepWakeSettle(at('09:00')))[0].detected).toBe(true);
  });
  it('stamps the night when there is one', async () => {
    col('sleepSessions')[D] = { sessionDate: D, startTime: at('00:00'), endTime: at('06:30'), totalDurationMinutes: 390 };
    await sweepWakeSettle(at('07:00'));
    expect(col('sleepSessions')[D].wakeConfirmedEnd).toBe(at('06:30'));
  });
  it('a local time is right in every zone, and across a clock change', () => {
    expect(new Date(localMoment('2026-07-01', '07:00', 'Europe/Berlin')).toISOString()).toBe('2026-07-01T05:00:00.000Z');
    expect(new Date(localMoment('2026-07-01', '07:00', 'Asia/Kolkata')).toISOString()).toBe('2026-07-01T01:30:00.000Z');
    expect(new Date(localMoment('2026-07-01', '07:00', 'Pacific/Auckland')).toISOString()).toBe('2026-06-30T19:00:00.000Z');
    expect(new Date(localMoment('2026-03-08', '07:00', 'America/New_York')).toISOString()).toBe('2026-03-08T11:00:00.000Z');
    expect(new Date(localMoment('2026-03-07', '07:00', 'America/New_York')).toISOString()).toBe('2026-03-07T12:00:00.000Z');
  });
});

describe('a source from an add-on', () => {
  it('is chosen by its id, does everything the others do, and can be taken out again', async () => {
    class Kettle extends WakeSource {
      readonly id = 'kettle'; readonly name = 'The kettle was switched on'; readonly uses = [] as const;
      async look(_day: string, when: Date) { return { up: true as const, endedAt: when.toISOString(), via: 'kettle', reason: 'the kettle is on', from: [], sources: ['kettle'] }; }
    }
    const remove = bindWakeSource(new Kettle());
    expect(() => bindWakeSource(new Kettle())).toThrow(/Duplicate/);
    choose({ wakeSource: 'kettle' });
    expect((await checkWakeSettled(D, at('06:00'))).detected).toBe(true);
    remove();
    expect((await chosenWake()).source.id).toBe('sleep-and-steps');
  });
});

describe('the latest confirmed wake, for the card, the summaries and research', () => {
  it('a stamped night says it', async () => {
    now.sleep = { sessionDate: D, wakeConfirmedEnd: at('07:00') }; now.wake = { sessionDate: '2015-06-09', wakeConfirmedEnd: 'x' };
    expect(await confirmedWake()).toEqual({ date: D, end: at('07:00') });
  });
  it('a newer night still waiting for its wake means no wake yet, never yesterday\'s', async () => {
    now.sleep = { sessionDate: D }; now.wake = { sessionDate: '2015-06-09', wakeConfirmedEnd: 'x' };
    expect(await confirmedWake()).toBeNull();
  });
  it('with no sleep tracker, the wake signal says it', async () => {
    now.wake = { sessionDate: D, wakeConfirmedEnd: at('07:00') };
    expect(await confirmedWake()).toEqual({ date: D, end: at('07:00') });
  });
});

describe('the Signals page', () => {
  const app = readFileSync('hosting/app.js', 'utf8');
  const read = (name: string) => new Function(`return ${app.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n?\\});\\n`))![1]}`)();
  it('offers the server\'s own sources, with the settings each one reads and the same defaults', () => {
    expect(read('_CFG_CHOICES').wakeSource).toEqual(Object.fromEntries(wakeSources().map(s => [s.id, s.name])));
    expect(read('_WAKE_USES')).toEqual(Object.fromEntries(wakeSources().map(s => [s.id, [...s.uses]])));
    expect(read('_CFG_DEFAULTS')['wake-detection']).toEqual(WAKE_DEFAULTS);
    expect(read('_CFG_CHOICES').sleepSource).toEqual({ ...SLEEP_SOURCES });
  });
  it('a setting that can\'t be right is refused', () => {
    expect(wakeSettingsProblem({ ...WAKE_DEFAULTS })).toBeNull();
    expect(wakeSettingsProblem({ wakeSource: 'nothing' })).toMatch(/does not exist/);
    expect(wakeSettingsProblem({ wakeAt: '7' })).toMatch(/07:00/);
    expect(wakeSettingsProblem({ fireStepThreshold: -1 })).toMatch(/zero or more/);
  });
});
