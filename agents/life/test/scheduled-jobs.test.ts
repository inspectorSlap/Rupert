/**
 * Every scheduled function, in every agent, is watched (agents/scheduled-jobs.ts), and one that breaks is told once.
 * This file reads all five agents, so the pull request checks run it for a change to any of them.
 */
import './fixtures/profile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(async () => ({})) }));

import { deliver } from '../src/comms/deliver';
import { COL } from '../src/firestore/collections';
import { handleAgentStatusSummarySignal, checkAgentSilence } from '../src/ingest/agent-status';
import { FAILING_MS, jobFailed, jobPart, longestGapMs, scheduledJobs, STAMP_MS, UNFINISHED_MS, type JobPart } from '../src/platform/scheduled-jobs';
import { runJobAlarms } from '../src/swarm/health-alarm';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse('2027-01-20T12:00:00Z');
const REPO = path.join(__dirname, '../../..');
const AGENTS = { life: 'agents/life/src', pm: 'agents/pm/functions/src', home: 'agents/home/functions/src', otto: 'agents/otto/functions/src', exchange: 'agents/exchange/functions/src' };

beforeEach(() => {
  fake.current.db._store.clear();
  vi.mocked(deliver).mockClear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('every scheduled function is watched', () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);
  const unwatched = (text: string) => [
    ...(/\bonSchedule\b/.test(text) ? ['uses onSchedule itself'] : []),
    ...[...text.matchAll(/(?:const (\w+) = [^;\n]*)?\bscheduledJob\(\s*'(\w+)'/g)].filter((m) => m[1] !== m[2]).map((m) => `${m[1]} is watched as ${m[2]}`),
  ];

  it.each(Object.entries(AGENTS))('in %s', (_agent, src) => {
    const files = walk(path.join(REPO, src)).filter((f) => path.basename(f) !== 'scheduled-jobs.ts').map((f) => ({ f, text: fs.readFileSync(f, 'utf8') }));
    expect(files.flatMap(({ f, text }) => unwatched(text).map((why) => `${path.relative(REPO, f)}: ${why}`))).toEqual([]);
    expect(files.flatMap(({ text }) => [...text.matchAll(/= [^;\n]*\bscheduledJob\(/g)]).length).toBeGreaterThan(3);
  });

  it('and one that isn\'t would be found', () => {
    expect(unwatched("import { onSchedule } from 'firebase-functions/v2/scheduler';")).toHaveLength(1);
    expect(unwatched("export const a = scheduledJob(\n  'b',\n")).toEqual(['a is watched as b']);
    expect(unwatched("export const a = scheduledJob('a', {")).toEqual([]);
  });
});

describe('how often a schedule runs', () => {
  it.each([
    ['every 1 minutes', MIN], ['*/2 * * * *', 2 * MIN], ['* * * * *', MIN], ['every 25 minutes', 25 * MIN], ['0 * * * *', HOUR], ['every 6 hours', 6 * HOUR],
    ['every 24 hours', DAY], ['0 2 * * *', DAY], ['every day 03:00', DAY], ['every 144 hours', 6 * DAY], ['0 9 * * 5', 7 * DAY], ['every monday 14:05', 7 * DAY],
    ['0 9 * * 1-5', 3 * DAY], ['0 9,17 * * *', 16 * HOUR], ['30 6 1 * *', 31 * DAY],
  ])('%s', (schedule, ms) => expect(longestGapMs(schedule)).toBe(ms));

  it('refuses one it can\'t read', () => expect(() => longestGapMs('now and then')).toThrow(/Unknown schedule/));
});

describe('when a job is broken', () => {
  const at = (schedule: string, rec: Parameters<typeof jobPart>[2]) => jobPart('job', schedule, rec, NOW).status;
  const failed = (failures: number, forMs: number) => ({ ok: false, lastRunAt: NOW - MIN, failures, failingSince: NOW - forMs, error: 'boom' });

  it('one failure of a nightly or weekly job is enough', () => {
    expect(at('0 2 * * *', failed(1, MIN))).toBe('red');
    expect(at('every monday 14:00', failed(1, MIN))).toBe('red');
    expect(jobPart('job', '0 2 * * *', failed(1, MIN), NOW).detail).toBe('Failed 1m ago: boom');
  });

  it('a frequent one has to keep failing', () => {
    expect(at('every 1 minutes', failed(1, MIN))).toBe('yellow');
    expect(at('every 1 minutes', failed(5, FAILING_MS - MIN))).toBe('yellow');
    expect(at('every 1 minutes', failed(12, FAILING_MS + MIN))).toBe('red');
    expect(at('0 * * * *', failed(1, 40 * MIN))).toBe('yellow');
    expect(at('0 * * * *', failed(2, HOUR))).toBe('red');
  });

  it('one that stopped running is', () => {
    const ran = (ago: number) => ({ ok: true, lastRunAt: NOW - ago });
    expect(at('every 1 minutes', ran(STAMP_MS + MIN))).toBe('green');
    expect(at('every 1 minutes', ran(20 * MIN))).toBe('red');
    expect(at('0 2 * * *', ran(25 * HOUR))).toBe('green');
    expect(at('0 2 * * *', ran(28 * HOUR))).toBe('red');
    expect(jobPart('job', '0 2 * * *', ran(3 * DAY), NOW).detail).toBe("Hasn't run for 3d. It should run at least every 24h");
  });

  it('one that started and never ended is, and a new one isn\'t late', () => {
    expect(at('0 2 * * *', { ok: true, lastRunAt: NOW - 10 * HOUR, startedAt: NOW - UNFINISHED_MS - MIN })).toBe('red');
    expect(at('0 2 * * *', { ok: true, lastRunAt: NOW - 10 * HOUR, startedAt: NOW - 20 * MIN })).toBe('green');
    expect(at('every monday 14:00', {})).toBe('green');
    expect(at('every monday 14:00', { watchedSince: NOW - 2 * DAY })).toBe('green');
    expect(at('every monday 14:00', { watchedSince: NOW - 8 * DAY })).toBe('red');
  });
});

describe('what a run leaves behind', () => {
  const setUp = (afterRun?: () => Promise<void>) => scheduledJobs({ db: () => fake.current.db, doc: (n) => fake.current.db.collection(COL.scheduledJobs).doc(n), afterRun });
  const record = (name: string) => fake.current.db._store.get(COL.scheduledJobs)?.get(name);
  const run = (fn: unknown) => (fn as { run(e: unknown): Promise<void> }).run({});

  it('an error that is thrown is kept, and still thrown', async () => {
    const { scheduledJob, jobParts } = setUp();
    const job = scheduledJob('nightly', { schedule: '0 2 * * *' }, async () => { throw new Error('no index'); });
    await expect(run(job)).rejects.toThrow('no index');
    expect(record('nightly')).toMatchObject({ ok: false, failures: 1, error: 'no index', lastRunAt: NOW });
    expect(await jobParts(NOW)).toMatchObject([{ id: 'job:nightly', status: 'red', detail: 'Failed 0m ago: no index' }]);
  });

  it('an error the job caught is kept too, and the job goes on', async () => {
    const { scheduledJob } = setUp();
    const after = vi.fn();
    const job = scheduledJob('watch', { schedule: 'every 144 hours' }, async () => {
      await Promise.reject(new Error('invalid_grant')).catch((err) => jobFailed('Gmail watch', err));
      after();
    });
    await run(job);
    expect(after).toHaveBeenCalled();
    expect(record('watch')).toMatchObject({ ok: false, error: 'Gmail watch: invalid_grant' });
    expect(() => jobFailed('outside a run')).not.toThrow();
  });

  it('a success clears a failure at once, and is otherwise written at most every few minutes', async () => {
    const { scheduledJob } = setUp();
    let bad = false;
    const job = scheduledJob('tick', { schedule: 'every 1 minutes' }, async () => { if (bad) throw new Error('x'); });
    await run(job);
    expect(record('tick').lastRunAt).toBe(NOW);
    vi.setSystemTime(NOW + MIN); await run(job);
    expect(record('tick').lastRunAt).toBe(NOW);
    vi.setSystemTime(NOW + STAMP_MS); await run(job);
    expect(record('tick').lastRunAt).toBe(NOW + STAMP_MS);
    bad = true;
    for (const m of [6, 7]) { vi.setSystemTime(NOW + m * MIN); await run(job).catch(() => {}); }
    expect(record('tick')).toMatchObject({ ok: false, failures: 2, failingSince: NOW + 6 * MIN });
    bad = false; vi.setSystemTime(NOW + 8 * MIN); await run(job);
    expect(record('tick')).toMatchObject({ ok: true, failures: 0, failingSince: null, error: null });
  });

  it('a record that can\'t be kept never fails the job', async () => {
    const { scheduledJob } = scheduledJobs({ db: () => { throw new Error('down'); }, doc: () => { throw new Error('down'); }, afterRun: async () => { throw new Error('down'); } });
    const body = vi.fn();
    await run(scheduledJob('nightly', { schedule: '0 2 * * *' }, body));
    expect(body).toHaveBeenCalledTimes(1);
  });

  it('a job nothing is known of is watched from now on', async () => {
    const { scheduledJob, jobParts } = setUp();
    scheduledJob('weekly', { schedule: 'every monday 14:00' }, async () => {});
    expect((await jobParts(NOW))[0].status).toBe('green');
    expect(record('weekly')).toEqual({ watchedSince: NOW });
    expect((await jobParts(NOW + 8 * DAY))[0].status).toBe('red');
    expect(() => scheduledJob('weekly', { schedule: '0 2 * * *' }, async () => {})).toThrow(/Two scheduled jobs/);
  });
});

describe('telling the operator', () => {
  const part = (status: JobPart['status'], name = 'nightlyCopy'): JobPart => ({ id: `job:${name}`, category: 'service', status, detail: 'Failed 5m ago: HTTP 403', checkedAt: new Date(NOW).toISOString() });
  const titles = () => vi.mocked(deliver).mock.calls.map(([d]) => d.title);
  const open = () => [...(fake.current.db._store.get(COL.swarmIncidents)?.values() ?? [])].filter((i: any) => !i.closedAt);

  it('once when it breaks and once when it works again', async () => {
    for (const s of ['green', 'red', 'red', 'red', 'red', 'green', 'green'] as const) await runJobAlarms('rupert_home', [part(s), part('green', 'other')]);
    expect(titles()).toEqual(["🔴 RupertHome: nightlyCopy isn't working", '🟢 RupertHome: nightlyCopy is working again']);
    expect(open()).toEqual([]);
  });

  it('nothing for one bad report, or for a job that only needs another try', async () => {
    for (const s of ['red', 'green', 'red', 'green', 'yellow', 'yellow'] as const) await runJobAlarms('rupert_otto', [part(s)]);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('at any hour: the operator\'s phone decides whether to sound, never a clock here', async () => {
    for (let h = 0; h < 24; h++) {
      vi.setSystemTime(NOW + h * HOUR);
      for (let i = 0; i < 2; i++) await runJobAlarms('rupert_home', [part('red', `job${h}`)]);
      expect(titles()).toHaveLength(h + 1);
    }
  });

  it('a broken job that is taken away stops being an outage, without a push', async () => {
    for (let i = 0; i < 2; i++) await runJobAlarms('rupert_life', [part('red'), part('green', 'other')]);
    expect(open()).toHaveLength(1);
    await runJobAlarms('rupert_life', [part('green', 'other')]);
    expect(open()).toEqual([]);
    expect(titles()).toHaveLength(1);
  });

  it('for every agent\'s report but Life\'s own, and only for jobs: the other parts are as they were', async () => {
    const report = (sourceAgent: string, sequenceNumber: number) => handleAgentStatusSummarySignal({ sourceAgent, sequenceNumber, components: [part('red'), { ...part('red'), id: 'weather' }] });
    for (const agent of ['rupert_pm', 'rupert_home', 'rupert_otto', 'swarm_exchange', 'rupert_life']) for (const n of [1, 2]) await report(agent, n);
    expect(titles()).toEqual(['RupertPM', 'RupertHome', 'Otto', 'Swarm exchange'].map((who) => `🔴 ${who}: nightlyCopy isn't working`));
  });

  it('when the Exchange\'s reports stop, but not before its first', async () => {
    await fake.current.db.collection('agent_status').doc('swarm_exchange').collection('_meta').doc('state').set({ lastAlertSeq: 3, lastReceivedAt: new Date(NOW - 9 * DAY).toISOString() });
    for (let i = 0; i < 3; i++) await checkAgentSilence(['swarm_exchange']);
    expect(deliver).not.toHaveBeenCalled();
    await handleAgentStatusSummarySignal({ sourceAgent: 'swarm_exchange', sequenceNumber: 1, components: [part('green')], periodStart: new Date(NOW - HOUR).toISOString(), periodEnd: new Date(NOW).toISOString() });
    vi.setSystemTime(NOW + 110 * MIN); await checkAgentSilence(['swarm_exchange']); await checkAgentSilence(['swarm_exchange']);
    expect(deliver).not.toHaveBeenCalled();
    vi.setSystemTime(NOW + 130 * MIN); await checkAgentSilence(['swarm_exchange']); await checkAgentSilence(['swarm_exchange']);
    expect(titles()).toEqual(['🔴 Swarm exchange: reporting is down']);
  });
});
