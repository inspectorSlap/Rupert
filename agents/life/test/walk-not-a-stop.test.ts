// A walk is not a stop: a round of golf is walking at every fix over a wide area. A long walk around a shop stays a stop,
// since every shop visit has a still or in-car fix. And a place offered as an answer has to be nearby.
import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: { firestore: { Timestamp: { now: () => 'now' }, FieldValue: { increment: (n: number) => n } } } }));
import { isWalk, resolveConfig, runLocationEngine, LOCATION_SIGNAL_DEFAULTS, type Fix } from '../src/location/location-signal';
import { guessPlace, type StopObservation } from '../src/location/place-guess';
import type { ConfirmedPlace } from '../src/location/place-corpus';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const cfg = resolveConfig();
const HOME = { lat: 35, lng: -120 };
const COURSE = { lat: 34.8, lng: -120.2 };     // a golf course, about 29 km from home
const min = (n: number) => n * 60_000;
const M_LAT = 1 / 111_320, M_LNG = 1 / (111_320 * Math.cos((COURSE.lat * Math.PI) / 180));

/** Fixes every 3 min round a circle of `radiusM` about the course: ~2 km/h, so the engine reads every one as static. */
const loop = (radiusM: number, n: number, activity: (i: number) => string): Fix[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / 12;
    return { tMs: min(3 * i), lat: COURSE.lat + radiusM * Math.sin(a) * M_LAT, lng: COURSE.lng + radiusM * Math.cos(a) * M_LNG, accuracyM: 30, activity: activity(i) };
  });

describe('isWalk: every fix walking AND spread wider than walk_spread_m', () => {
  it('defaults to 150 m', () => expect(LOCATION_SIGNAL_DEFAULTS.walk_spread_m).toBe(150));
  it("the golf course's walking stretches are walks (12 of 12 walking over 248 m; 9 of 9 over 199 m)", () => {
    expect(isWalk({ walking: 12 }, 12, 248.3, cfg)).toBe(true);
    expect(isWalk({ walking: 9 }, 9, 199.3, cfg)).toBe(true);
  });
  it('a clothes shop stays a stop: 8 of 13 walking, 8 m', () => expect(isWalk({ walking: 8, still: 5 }, 13, 8, cfg)).toBe(false));
  it('a store visit wider than 150 m stays a stop when one fix is not walking (61% walking over 182 m)', () =>
    expect(isWalk({ walking: 11, still: 7 }, 18, 182, cfg)).toBe(false));
  it('all walking inside a store-sized spread stays a stop', () => expect(isWalk({ walking: 6 }, 6, 65.2, cfg)).toBe(false));
  it('the spread is a setting', () => expect(isWalk({ walking: 6 }, 6, 65.2, resolveConfig({ walk_spread_m: 60 }))).toBe(true));
  it('an unknown activity is never read as walking', () => expect(isWalk({ unknown: 9 }, 9, 300, cfg)).toBe(false));
});

describe('the engine: a walk writes no stop', () => {
  it('a 33-minute loop at walking pace, walking at every fix, 180 m out: a period, but a walk and not meaningful', () => {
    const p = runLocationEngine(loop(180, 12, () => 'walking'), cfg, HOME).periods;
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ walk: true, meaningful: false });
    expect(p[0].dwellMin).toBeGreaterThanOrEqual(cfg.min_meaningful_dwell_min);
  });
  it('the same loop with one still fix (a rack, the register) is a stop', () => {
    const p = runLocationEngine(loop(180, 12, (i) => (i === 5 ? 'still' : 'walking')), cfg, HOME).periods;
    expect(p[0]).toMatchObject({ walk: false, meaningful: true });
  });
  it('walking at every fix inside a store (40 m) is a stop', () => {
    const p = runLocationEngine(loop(40, 12, () => 'walking'), cfg, HOME).periods;
    expect(p[0]).toMatchObject({ walk: false, meaningful: true });
  });
});

describe('a choice is a nearby place', () => {
  const place = (o: Partial<ConfirmedPlace>): ConfirmedPlace => ({ id: 'p', name: 'x', category: 'other', lat: 0, lng: 0, aliases: [], confirmedCount: 1,
    lastConfirmedAt: 'now' as any, createdAt: 'now' as any, source: 'operator_confirmation', ...o });
  const stop: StopObservation = { ...COURSE, accuracyM: 30, dwellMin: 30, arrivedAtIso: '2026-12-11T15:55:00.000Z', candidates: ['The Sound Space'] };
  const hashery = place({ id: 'hash', name: 'The Corner Kitchen', lat: 34.9, lng: -120.33 });   // about 16 km

  it('the nearest confirmed place 16 km away is not offered', async () => {
    const g = await guessPlace(stop, { confirmedPlaces: [hashery] });
    expect(g.matched).toBe('candidate');
    expect(g.alternatives.map(a => a.name)).not.toContain('The Corner Kitchen');
  });
  it('one just outside the match radius (within twice it) still is', async () => {
    const clubhouse = place({ id: 'club', name: 'Oakfield Golf Club', lat: COURSE.lat + 150 * M_LAT, lng: COURSE.lng });   // 150 m; match radius 105 m
    const g = await guessPlace(stop, { confirmedPlaces: [hashery, clubhouse] });
    expect(g.alternatives.map(a => a.name)).toEqual(['Oakfield Golf Club']);
  });
});

describe('the web app shows the walk spread with its engine default', () => {
  it('Signals → Location fine-tuning lists walk_spread_m at the default', () => {
    const app = readFileSync(resolve(__dirname, '../hosting/app.js'), 'utf8');
    expect(app).toContain(`['walk_spread_m', 'Walking the whole time over more than this is a walk, not a stop', 'm', false, ${LOCATION_SIGNAL_DEFAULTS.walk_spread_m}]`);
    expect(app).toContain(`['relocate_radius_m', 'Settling farther than this is a new place', 'm', false, ${LOCATION_SIGNAL_DEFAULTS.relocate_radius_m}]`);
  });
});
