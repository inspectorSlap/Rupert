import './fixtures/profile';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
const rollups = vi.hoisted(() => ({ run: vi.fn(async () => ({ printer: 'published' })) }));
vi.mock('../src/signals/daily', () => ({ runDailyRollups: rollups.run }));

import { connectPrintJobs, missingPrintJobs, importConnectPrints, upsertPrintJobs, type ConnectJob } from '../src/ingest/prusa-jobs';
import { COL } from '../src/firestore/collections';
import { RAW } from '../src/signals/raw-collections';

const STAND = 'sample_stand';
const CART = 'sample_box';
const job = (id: number, state: string, end: number, time_printing: number, name: string): ConnectJob => ({ id, state, end, time_printing, file: { display_name: `${name}.bgcode` } });
const JOBS = [
  job(303, 'FIN_OK', 1449977837, 27525, STAND),
  job(302, 'FIN_STOPPED', 1449780460, 5, STAND),
  job(301, 'FIN_STOPPED', 1449780305, 15752, STAND),
  job(300, 'FIN_OK', 1449752524, 1901, CART),
  job(299, 'FIN_OK', 1449748757, 1951, CART),
];
const NOW = Date.parse('2015-12-13T16:00:00Z');
const stored = () => [...(fake.current.db._store.get(RAW.printJobs)?.values() ?? [])] as any[];

describe('connectPrintJobs', () => {
  it('takes the finished prints and leaves the stopped ones', () => {
    expect(connectPrintJobs(JOBS).map(j => [j.fileName, j.finishedAt, j.durationSecs, j.source])).toEqual([
      [`${STAND}.bgcode`, '2015-12-13T03:37:17.000Z', 27525, 'connect'],
      [`${CART}.bgcode`, '2015-12-10T13:02:04.000Z', 1901, 'connect'],
      [`${CART}.bgcode`, '2015-12-10T11:59:17.000Z', 1951, 'connect'],
    ]);
  });
  it('a finished job it cannot read stops the import, naming the job', () => {
    expect(() => connectPrintJobs([{ ...JOBS[0], end: null }])).toThrow(/303/);
  });
});

describe('missingPrintJobs', () => {
  const [, later, earlier] = connectPrintJobs(JOBS);
  it('a print the bridge recorded minutes later is the same print', () => {
    expect(missingPrintJobs([later], [{ fileName: CART, finishedAtMs: Date.parse(later.finishedAt) + 14 * 60_000 }])).toEqual([]);
  });
  it('the same file printed again straight after is another print', () => {
    expect(missingPrintJobs([later], [{ fileName: CART, finishedAtMs: Date.parse(earlier.finishedAt) }])).toEqual([later]);
  });
});

describe('importConnectPrints', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); fake.current.db._store.clear(); rollups.run.mockClear(); });
  afterEach(() => vi.useRealTimers());

  it('a dry run lists the missing prints and writes nothing', async () => {
    const r = await importConnectPrints(JOBS, false);
    expect(r).toMatchObject({ finished: 3, days: {} });
    expect(r.added).toHaveLength(3);
    expect(stored()).toEqual([]);
    expect(rollups.run).not.toHaveBeenCalled();
  });

  it('adds the prints, recounts the signal keeping the printer state, and re-derives each Eastern day', async () => {
    await fake.current.db.collection(COL.signalOutputs).doc('printer').set({ current: { key: 'current', value: { printerState: 'FINISHED', currentJob: null, weekCount: 0 } } });
    const r = await importConnectPrints(JOBS, true);
    expect(stored().map(j => [j.fileName, j.source])).toEqual([[STAND, 'connect'], [CART, 'connect'], [CART, 'connect']]);
    const value = (await fake.current.db.collection(COL.signalOutputs).doc('printer').get()).get('current.value');
    expect(value).toMatchObject({ printerState: 'FINISHED', todayCount: 0, weekCount: 3, monthCount: 3 });
    expect(r.days).toEqual({ '2015-12-10': 'published', '2015-12-12': 'published' });
  });

  it('run again, or over prints Life already has, it adds nothing', async () => {
    await importConnectPrints(JOBS, true);
    expect((await importConnectPrints(JOBS, true)).added).toEqual([]);
    expect(stored()).toHaveLength(3);
  });

  it("today's print waits for the nightly rollup", async () => {
    const r = await importConnectPrints([JOBS[0]], true, Date.parse('2015-12-13T04:30:00Z'));
    expect(r.added).toHaveLength(1);
    expect(r.days).toEqual({});
  });

  it('a print the bridge records keeps its name without the extension, as before', async () => {
    await upsertPrintJobs([{ fileName: `${CART}.bgcode`, finishedAt: '2015-12-10T13:02:04.000Z', durationSecs: 1901, source: 'bridge' }]);
    expect(stored()[0].fileName).toBe(CART);
  });
});
