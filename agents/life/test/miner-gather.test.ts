import './fixtures/profile';
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

vi.mock('../src/signals/reader', () => ({
  SignalReader: {
    recent: vi.fn(async () => [
      { key: '2026-10-12', value: { dataDate: '2026-10-12', nightlyHrvMs: 91 } },
      { key: '2026-10-11', value: { dataDate: '2026-10-11', nightlyHrvMs: 103 } },
      { key: '2026-10-10', value: { dataDate: '2026-10-10', nightlyHrvMs: 97 } },
    ]),
    day: vi.fn(async () => null),
    current: vi.fn(async () => null),
    locationWindow: vi.fn(async () => ({ value: { device: null, stops: [] } })),
    feedHealth: vi.fn(async () => []),
    thresholdEvents: vi.fn(async () => []),
    latestEndedSleepDate: vi.fn(async () => null),
  },
}));
vi.mock('../src/firestore/admin', () => {
  const makeQuery = (): any => { const q: any = { where: () => q, orderBy: () => q, limit: () => q, get: async () => ({ docs: [] }) }; return q; };
  return { db: { collection: () => makeQuery() }, admin: {} };
});
vi.mock('../src/firestore/db', () => ({ getPendingBriefingItems: vi.fn(async () => []) }));
vi.mock('../src/environment/adapters/openweather', () => ({ activeAlerts: vi.fn(() => []) }));
vi.mock('../src/brain/notability', () => ({ computeNotability: vi.fn(async () => []) }));
vi.mock('../src/brain/day-context', () => ({ buildDayContext: vi.fn(async () => null) }));
vi.mock('../src/profile/operator', () => ({ getOperatorProfile: vi.fn(async () => null) }));
vi.mock('../src/analysis/runner', () => ({ freshAnalysisResults: vi.fn(async () => []), runScheduledAnalyses: vi.fn(async () => true) }));

import { hrvLastNights, HRV_CLEAN_FROM, gather, weekdayLabel } from '../src/miner/gather';
import { SignalReader } from '../src/signals/reader';

describe('weekday labels (R3)', () => {
  it.each([['2026-11-11', 'Wednesday, Nov 11'], ['2026-11-13', 'Friday, Nov 13'], ['2026-11-15', 'Sunday, Nov 15'], ['2026-11-17', 'Tuesday, Nov 17'], ['2026-11-20', 'Friday, Nov 20']])(
    'weekdayLabel(%s) is %s', (date, label) => expect(weekdayLabel(date)).toBe(label));
  afterEach(() => (SignalReader.current as any).mockImplementation(async () => null));
  it('body.dateLabel labels the weigh-in\'s own date, not the brief\'s, and the brief carries its own label', async () => {
    (SignalReader.current as any).mockImplementation(async (name: string) => name === 'body'
      ? { value: { date: '2026-11-17', weight_lb: 181.2, body_fat: null, deltaLb: -0.4, previousDate: '2026-11-15' } } : null);
    const g = await gather('2026-11-20', {});
    expect(g.body).toMatchObject({ date: '2026-11-17', dateLabel: 'Tuesday, Nov 17' });
    expect(g.dateLabel).toBe('Friday, Nov 20');
    expect(g.yesterdayLabel).toBe('Thursday, Nov 19');
  });
});

describe('HRV: the last 3 nights, each on its own (decision A)', () => {
  it('returns the three nightly values individually, newest first — not an average', async () => {
    expect(await hrvLastNights('2026-10-12', 3)).toEqual([
      { date: '2026-10-12', ms: 91 }, { date: '2026-10-11', ms: 103 }, { date: '2026-10-10', ms: 97 }]);
  });
  it('reads them from the HRV signal (nothing recomputed), on or before the brief day', async () => {
    expect(SignalReader.recent).toHaveBeenCalledWith('hrv', 3, { onOrBefore: '2026-10-12' });
  });
  it('drops nights before clean UH HRV (09-15)', async () => {
    (SignalReader.recent as any).mockResolvedValueOnce([
      { key: '2026-09-15', value: { dataDate: '2026-09-15', nightlyHrvMs: 80 } },
      { key: '2026-09-14', value: { dataDate: '2026-09-14', nightlyHrvMs: 40 } },
    ]);
    expect(await hrvLastNights('2026-09-15', 3)).toEqual([{ date: '2026-09-15', ms: 80 }]);
    expect(HRV_CLEAN_FROM).toBe('2026-09-15');
  });
});

describe('gather guards', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/miner/gather.ts'), 'utf8');
  it('never averages the last nights', () => expect(src).not.toMatch(/lastNights[\s\S]{0,80}reduce\(/));
  it('reads no spot HRV', () => expect(src).not.toMatch(/intradaySpot/));
  it('every input is gathered on its own (a failure is recorded, not fatal)', () => {
    for (const input of ['sleep', 'HRV last 3 nights', 'weather', 'calendar', 'day context', 'location', 'life events', 'recent questions', 'solar', 'feed health', 'analysis', 'overnight insights'])
      expect(src).toContain(`safe('${input}'`);
  });
  it('keeps the analysis results the current brief reads (do not lose data)', () => expect(src).toMatch(/freshAnalysisResults/));
});

describe('gather(): recentVisits is populated from the location window, alongside (not instead of) yesterdayStops', () => {
  const D = '2026-10-12';
  const addDays = (date: string, n: number): string => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const yday = addDays(D, -1);

  it('a normal morning: yesterdayStops still carries yesterday\'s stop, and recentVisits carries the Ridge-Diner-style shape, from the SAME read', async () => {
    (SignalReader.locationWindow as any).mockResolvedValueOnce({
      value: {
        device: { lat: 1, lon: 2 },
        stops: [
          { arrivedAt: `${yday}T15:00:00.000Z`, leftAt: `${yday}T16:30:00.000Z`, placeName: 'Office', placeSource: 'confirmed' },
          { arrivedAt: `${addDays(D, -2)}T20:00:00.000Z`, placeName: 'Sample Diner', placeSource: 'confirmed', signal: { dwellMin: 30 } },
          { arrivedAt: `${addDays(D, -4)}T20:00:00.000Z`, placeName: 'Sample Diner', placeSource: 'confirmed', signal: { dwellMin: 25 } },
        ],
      },
    });
    const g = await gather(D, {});
    expect(g.location?.yesterdayStops).toHaveLength(1);
    expect(g.location?.yesterdayStops[0]).toMatchObject({ place: 'Office', confirmed: true, arrived: `${yday}T15:00:00.000Z` });
    expect(g.recentVisits).not.toBeNull();
    const ridge = g.recentVisits!.places.find(p => p.place === 'Sample Diner');
    expect(ridge).toBeTruthy();
    expect(ridge!.visitsThisWeek).toBe(2);
    expect(ridge!.visitsPriorDays).toBe(0);
  });

  it('boundary: zero stops in the window — both fields stay populated-but-empty, never clobbered into null', async () => {
    (SignalReader.locationWindow as any).mockResolvedValueOnce({ value: { device: null, stops: [] } });
    const g = await gather(D, {});
    expect(g.location).toEqual({ current: null, yesterdayStops: [] });
    expect(g.recentVisits).toEqual({ date: D, places: [], unnamed: [] });
  });

  it('boundary: the location read fails entirely — both fields are null together, and the failure is recorded', async () => {
    (SignalReader.locationWindow as any).mockRejectedValueOnce(new Error('location index missing'));
    const g = await gather(D, {});
    expect(g.location).toBeNull();
    expect(g.recentVisits).toBeNull();
    expect(g.errors.some(e => e.input === 'location' && e.error.includes('location index missing'))).toBe(true);
  });

  it('boundary: a stop whose place name resolves to null lands in yesterdayStops (place: null) AND recentVisits.unnamed, never dropped from either', async () => {
    (SignalReader.locationWindow as any).mockResolvedValueOnce({
      value: { device: null, stops: [{ arrivedAt: `${yday}T15:00:00.000Z`, placeName: null, placeSource: 'guess' }] },
    });
    const g = await gather(D, {});
    expect(g.location?.yesterdayStops).toHaveLength(1);
    expect(g.location?.yesterdayStops[0]).toMatchObject({ place: null, confirmed: false });
    expect(g.recentVisits?.places).toEqual([]);
    expect(g.recentVisits?.unnamed).toHaveLength(1);
  });
});
