import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { summarizeRecentVisits, formatRecentVisits, RECENT_WEEK_DAYS, RECENT_LOOKBACK_DAYS, type RecentStop } from '../src/miner/recent-visits';

const D = '2026-10-12';
const addDays = (date: string, n: number): string => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const at = (date: string, hh = 18): string => `${date}T${String(hh).padStart(2, '0')}:00:00.000Z`;

describe('summarizeRecentVisits: the Ridge-Diner shape is distinguishable from routine data (qa-unusual-visit-shape)', () => {
  const stops: RecentStop[] = [
    { arrivedAt: at(addDays(D, -1)), placeName: 'Sample Diner', placeSource: 'confirmed', signal: { dwellMin: 35 } },
    { arrivedAt: at(addDays(D, -4)), placeName: 'Sample Diner', placeSource: 'confirmed', signal: { dwellMin: 25 } },
    { arrivedAt: at(addDays(D, -10)), placeName: 'Routine Diner', placeSource: 'confirmed', signal: { dwellMin: 30 } },
    { arrivedAt: at(addDays(D, -40)), placeName: 'Routine Diner', placeSource: 'confirmed', signal: { dwellMin: 30 } },
    { arrivedAt: at(addDays(D, -75)), placeName: 'Routine Diner', placeSource: 'confirmed', signal: { dwellMin: 30 } },
  ];
  const rv = summarizeRecentVisits(stops, D);

  it('Sample Diner reads as unusual-looking data: a high this-week count against a ZERO prior-90-day count', () => {
    const ridge = rv.places.find(p => p.place === 'Sample Diner');
    expect(ridge).toBeTruthy();
    expect(ridge!.visitsThisWeek).toBe(2);
    expect(ridge!.visitsPriorDays).toBe(0);
  });

  it('a place visited regularly in the prior 90 days but not this week is NOT in the this-week block', () => {
    expect(rv.places.find(p => p.place === 'Routine Diner')).toBeUndefined();
    expect(rv.places.map(p => p.place)).not.toContain('Routine Diner');
    expect(rv.places).toHaveLength(1);
  });

  it('Sample Diner has no last-visit-before-this-week field, and its line renders no extra clause', () => {
    const ridge = rv.places.find(p => p.place === 'Sample Diner')!;
    expect(ridge.lastVisitBeforeWeek).toBeUndefined();
    expect(formatRecentVisits(rv)).not.toMatch(/last before that/);
  });

  it('the two shapes are distinguishable in the rendered block too', () => {
    const text = formatRecentVisits(rv);
    expect(text).toContain('Sample Diner');
    expect(text).not.toContain('Routine Diner');
  });
});

describe('summarizeRecentVisits: the 7-day/90-day boundary is bucketed per the documented inclusive/exclusive rule (qa-boundary-dates)', () => {
  it('a stop dated EXACTLY 7 days ago counts as PRIOR, not this-week — the week window is [0, 7) days', () => {
    const stops: RecentStop[] = [
      { arrivedAt: at(addDays(D, -2)), placeName: 'Edge Cafe', placeSource: 'confirmed' },
      { arrivedAt: at(addDays(D, -RECENT_WEEK_DAYS)), placeName: 'Edge Cafe', placeSource: 'confirmed' },
    ];
    const edge = summarizeRecentVisits(stops, D).places.find(p => p.place === 'Edge Cafe')!;
    expect(edge.visitsThisWeek).toBe(1);
    expect(edge.visitsPriorDays).toBe(1);
  });

  it('a stop dated EXACTLY 90 days ago is excluded entirely — the lookback window is [0, 90) days, not inclusive of day 90', () => {
    const stops: RecentStop[] = [
      { arrivedAt: at(addDays(D, -3)), placeName: 'Old Cafe', placeSource: 'confirmed' },
      { arrivedAt: at(addDays(D, -RECENT_LOOKBACK_DAYS)), placeName: 'Old Cafe', placeSource: 'confirmed' },
    ];
    const old = summarizeRecentVisits(stops, D).places.find(p => p.place === 'Old Cafe')!;
    expect(old.visitsThisWeek).toBe(1);
    expect(old.visitsPriorDays).toBe(0);
  });

  it('a stop at 89 days ago (just inside the lookback) IS counted as prior — the boundary is exactly 90, not 89', () => {
    const stops: RecentStop[] = [
      { arrivedAt: at(addDays(D, -3)), placeName: 'Borderline Cafe', placeSource: 'confirmed' },
      { arrivedAt: at(addDays(D, -(RECENT_LOOKBACK_DAYS - 1))), placeName: 'Borderline Cafe', placeSource: 'confirmed' },
    ];
    expect(summarizeRecentVisits(stops, D).places.find(p => p.place === 'Borderline Cafe')!.visitsPriorDays).toBe(1);
  });
});

describe('summarizeRecentVisits: the last visit before this week', () => {
  it('a place with a stop at 10 days ago reports that stop as its last visit before this week', () => {
    const stops: RecentStop[] = [
      { arrivedAt: at(addDays(D, -2)), placeName: 'Sample Diner', placeSource: 'confirmed' },
      { arrivedAt: at(addDays(D, -10)), placeName: 'Sample Diner', placeSource: 'confirmed' },
    ];
    const ridge = summarizeRecentVisits(stops, D).places[0];
    expect(ridge.visitsPriorDays).toBe(1);
    expect(ridge.lastVisitBeforeWeek).toBe(at(addDays(D, -10)));
  });

  it('with several prior stops (ages 10 and 40) it reports the most recent one (age 10)', () => {
    const stops: RecentStop[] = [
      { arrivedAt: at(addDays(D, -1)), placeName: 'Routine Diner', placeSource: 'confirmed' },
      { arrivedAt: at(addDays(D, -40)), placeName: 'Routine Diner', placeSource: 'confirmed' },
      { arrivedAt: at(addDays(D, -10)), placeName: 'Routine Diner', placeSource: 'confirmed' },
    ];
    const diner = summarizeRecentVisits(stops, D).places[0];
    expect(diner.visitsPriorDays).toBe(2);
    expect(diner.lastVisitBeforeWeek).toBe(at(addDays(D, -10)));
  });

  it('a place with zero prior visits leaves the field undefined', () => {
    const stops: RecentStop[] = [{ arrivedAt: at(addDays(D, -1)), placeName: 'New Cafe', placeSource: 'likely' }];
    const cafe = summarizeRecentVisits(stops, D).places[0];
    expect(cafe.visitsPriorDays).toBe(0);
    expect(cafe).not.toHaveProperty('lastVisitBeforeWeek');
  });

  it('formatRecentVisits appends the last visit before this week only when present', () => {
    const withPrior = summarizeRecentVisits([
      { arrivedAt: at(addDays(D, -1)), placeName: 'Routine Diner', placeSource: 'confirmed', signal: { dwellMin: 30 } },
      { arrivedAt: at(addDays(D, -10), 18), placeName: 'Routine Diner', placeSource: 'confirmed' },
    ], D);
    const line = formatRecentVisits(withPrior).split('\n').find(l => l.includes('Routine Diner'))!;
    expect(line).toContain('1 visit, 30 min this week; 1 in the 83 days before');
    expect(line).toContain(`last before that: ${addDays(D, -10)} `);
    expect(line).toMatch(/PM$/);
  });
});

describe('summarizeRecentVisits: zero stops in the window', () => {
  it('returns an empty-but-valid structure — never null, never a throw', () => {
    expect(summarizeRecentVisits([], D)).toEqual({ date: D, places: [], unnamed: [] });
  });
  it('formatRecentVisits states plainly there were no stops', () => {
    expect(formatRecentVisits(summarizeRecentVisits([], D))).toMatch(/no stops this week/);
  });
});

describe('summarizeRecentVisits: a place name resolving to null', () => {
  it('a this-week stop with no placeName goes to `unnamed`, never dropped, never crossed with `places`', () => {
    const arrived = at(addDays(D, -2));
    const stops: RecentStop[] = [{ arrivedAt: arrived, placeName: null, placeSource: 'guess', signal: { dwellMin: 15 } }];
    const rv = summarizeRecentVisits(stops, D);
    expect(rv.places).toEqual([]);
    expect(rv.unnamed).toEqual([{ arrived, dwellMin: 15 }]);
  });
  it('a whitespace-only placeName is treated the same as null (trimmed to empty)', () => {
    const arrived = at(addDays(D, -2));
    const stops: RecentStop[] = [{ arrivedAt: arrived, placeName: '   ', placeSource: 'likely', signal: { dwellMin: 5 } }];
    const rv = summarizeRecentVisits(stops, D);
    expect(rv.places).toEqual([]);
    expect(rv.unnamed).toHaveLength(1);
  });
  it('a PRIOR-window stop with no placeName contributes to neither `places` nor `unnamed` (prior visits are counted by name only)', () => {
    const stops: RecentStop[] = [{ arrivedAt: at(addDays(D, -20)), placeName: null, placeSource: 'guess' }];
    const rv = summarizeRecentVisits(stops, D);
    expect(rv.places).toEqual([]);
    expect(rv.unnamed).toEqual([]);
  });
  it('formatRecentVisits renders the unnamed stop plainly, never throwing', () => {
    const arrived = at(addDays(D, -2));
    const rv = summarizeRecentVisits([{ arrivedAt: arrived, placeName: null, signal: { dwellMin: 15 } }], D);
    expect(() => formatRecentVisits(rv)).not.toThrow();
    expect(formatRecentVisits(rv)).toMatch(/unnamed stop/);
  });
});
