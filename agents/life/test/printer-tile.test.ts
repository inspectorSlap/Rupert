import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// Production's midnight-boundary fixture runs in Eastern time.
vi.mock('../src/profile/settings', async importOriginal => {
  const { settings } = await importOriginal<typeof import('../src/profile/settings')>();
  return { settings: { ...settings, static: { ...settings.static, timezone: 'America/New_York' } } };
});

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
vi.mock('../src/signals/daily', () => ({ runDailyRollups: vi.fn() }));

import { queryPrintCounts, upsertPrintJobs } from '../src/ingest/prusa-jobs';
// @ts-ignore a plain ES module from hosting/, no types
const tile = await import('../hosting/modules/printer-tile.js');

const NOW = Date.parse('2023-12-13T16:00:00Z');
const END = '_0.4n_0.2mm_PETG_COREONE_';
const p = (name: string, endAt: string, durationSecs: number) => ({ fileName: name, endAt, durationSecs });
const STAND = `STAND_ONLY_with_long_test_name_GEOMETRY_ONLY${END}7h25m`;
const V3 = `sample_v3_GEOMETRY_ONLY${END}19m`;
const WEEK = [
  p(STAND, '2023-12-13T03:00:00Z', 27000), p(V3, '2023-12-10T13:00:00Z', 2000), p(V3, '2023-12-10T11:00:00Z', 2001),
  p(STAND, '2023-12-10T05:00:00Z', 27000), p(STAND, '2023-12-09T20:00:00Z', 27720), p(`TEST_DATA_stand_only_GEOMETRY_ONLY${END}8h54m`, '2023-12-09T12:00:00Z', 33480),
  p(V3, '2023-12-09T02:00:00Z', 2239), p(`sample_v2_GEOMETRY_ONLY${END}19m`, '2023-12-09T00:00:00Z', 1920), p(`demo_parts_GEOMETRY_ONLY${END}1h6m`, '2023-12-08T21:00:00Z', 4800),
];
const OLD = p('00_old_fit_test_0.4n_0.2mm_PETG_COREONE_18m', '2023-11-23T19:00:00Z', 2006);
const body = (pt: Record<string, unknown>) => tile.printerBody({ recentPrints: [...WEEK, OLD], printerState: 'FINISHED', currentJob: null, ...pt }, { nowMs: NOW, when: (ms: number) => new Date(ms).toISOString().slice(0, 10) }) as string;
const words = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('the Printer tile', () => {
  it('says what the nine were: each file once, its whole name, how many times, what in, and how long in all', () => {
    const w = words(body({}));
    expect(w).toContain('This week: 9 prints, 35h 36m of printing');
    expect(w).toContain('|STAND ONLY with long test name GEOMETRY ONLY|3 times · PETG · last 2023-12-13|22h 42m|');
    expect(w).toContain('|sample v3 GEOMETRY ONLY|3 times · PETG · last 2023-12-10|1h 44m|');
    expect(w).toContain('|demo parts GEOMETRY ONLY|PETG · last 2023-12-08|1h 20m|');
    expect(w).not.toContain('old');
    expect(w.match(/sample v3/g)).toHaveLength(1);
  });
  it('a name the slicer did not end is left as it is, whole', () => {
    expect(tile.printName('Otto_stand_v2.bgcode')).toEqual({ name: 'Otto stand v2', material: null });
    expect(tile.printName('box_0.4n_0.15mm_PLA_MK4_1d2h3m.gcode')).toEqual({ name: 'box', material: 'PLA' });
    expect(tile.printName('')).toEqual({ name: 'A print with no name', material: null });
  });
  it('while it prints: what, how far and how long is left; when it does not, it says so', () => {
    const job = { fileName: `${STAND}.bgcode`, progress: 0.25, timeElapsed: 6000, timeRemaining: 18000 };
    expect(words(body({ printerState: 'PRINTING', currentJob: job }))).toMatch(/^\|Printing\| · 25%\| · 5h left\|STAND ONLY with long test name GEOMETRY ONLY\|/);
    expect(words(body({}))).toMatch(/^\|Not printing\|/);
    expect(words(body({ currentJob: job }))).toMatch(/^\|Not printing\|This week/);
    expect(words(tile.printerBody({}, { nowMs: NOW, when: String }))).toBe('|No word from the printer|Nothing printed in the last 7 days.|');
  });
});

describe("the printer signal's counts", () => {
  beforeEach(() => { fake.current.store?.clear?.(); vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  it("today is operator's day: last night's print is not today's; and every print it counts this week is named", async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ fileName: `clip_${i}`, finishedAt: new Date(NOW - 864e5 - i * 36e5).toISOString(), durationSecs: 600, source: 'bridge' as const }));
    await upsertPrintJobs([{ fileName: STAND, finishedAt: '2023-12-13T03:00:00Z', durationSecs: 27000, source: 'bridge' }, ...many]);
    const c = await queryPrintCounts();
    expect([c.todayCount, c.weekCount, c.recentPrints.length]).toEqual([0, 26, 26]);
    await upsertPrintJobs([{ fileName: V3, finishedAt: '2023-12-13T15:00:00Z', durationSecs: 1900, source: 'bridge' }]);
    expect((await queryPrintCounts()).todayCount).toBe(1);
  });
});
