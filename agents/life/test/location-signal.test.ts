import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { classifyInstant, resolveConfig, runLocationEngine, haversineM, type Fix } from '../src/location/location-signal';
import { replayIncremental, processFix, emptyState } from '../src/signals/location-state';

const cfg = resolveConfig();
const HOME = { lat: 35.0, lng: -120.0 };
const AWAY = { lat: 35.006, lng: -119.991 };
const min = (n: number) => n * 60_000;

const fix = (o: Partial<Fix> & { tMs: number }): Fix => ({ lat: AWAY.lat, lng: AWAY.lng, activity: 'still', accuracyM: 15, ...o });

describe('classifyInstant — GPS displacement is the authority', () => {
  it('stationary GPS tagged in_vehicle → STATIC (the sticky-AR fix)', () => {
    const prev = fix({ tMs: 0, activity: 'in_vehicle' });
    const cur  = fix({ tMs: min(2), activity: 'in_vehicle' });
    expect(classifyInstant(prev, cur, cfg)).toBe('static');
  });

  it('real GPS movement → MOVING even if the tag says still', () => {
    const prev = fix({ tMs: 0, lat: 35.006, lng: -119.991, activity: 'still' });
    const cur  = fix({ tMs: min(2), lat: 35.005, lng: -120.0000, activity: 'still' });
    expect(classifyInstant(prev, cur, cfg)).toBe('moving');
  });

  it('sub-accuracy GPS jitter is NOT movement → STATIC', () => {
    const prev = fix({ tMs: 0, lat: 35.006, lng: -119.991, accuracyM: 30 });
    const cur  = fix({ tMs: min(2), lat: 35.00618, lng: -119.991, accuracyM: 30, activity: 'in_vehicle' });
    expect(classifyInstant(prev, cur, cfg)).toBe('static');
  });

  it('no prior fix → falls back to the activity tag', () => {
    expect(classifyInstant(null, fix({ tMs: 0, activity: 'in_vehicle' }), cfg)).toBe('moving');
    expect(classifyInstant(null, fix({ tMs: 0, activity: 'still' }), cfg)).toBe('static');
    expect(classifyInstant(null, fix({ tMs: 0, activity: 'unknown' }), cfg)).toBe('unknown');
  });

  it('non-positive dt → activity fallback (no divide-by-zero movement)', () => {
    const prev = fix({ tMs: min(5), activity: 'still' });
    const cur  = fix({ tMs: min(5), activity: 'in_vehicle' });
    expect(classifyInstant(prev, cur, cfg)).toBe('moving');
  });
});

describe('engine integration — a parked-but-in_vehicle cluster opens a stop', () => {
  it('recovers a 15 min stationary in_vehicle cluster the old veto would drop', () => {
    const fixes: Fix[] = [
      fix({ tMs: 0,       lat: 35.015, lng: -120.01, activity: 'in_vehicle' }),
      fix({ tMs: min(3),  lat: 35.0007, lng: -120.0, activity: 'in_vehicle' }),
      fix({ tMs: min(6),  activity: 'in_vehicle' }),
      fix({ tMs: min(9),  activity: 'in_vehicle' }),
      fix({ tMs: min(12), activity: 'in_vehicle' }),
      fix({ tMs: min(15), activity: 'in_vehicle' }),
      fix({ tMs: min(21), activity: 'in_vehicle' }),
      fix({ tMs: min(24), lat: 35.005, lng: -120.0, activity: 'in_vehicle' }),
      fix({ tMs: min(27), lat: 35.025, lng: -120.01, activity: 'in_vehicle' }),
    ];
    const periods = replayIncremental(fixes, cfg, HOME).filter(p => p.meaningful && !p.atHome);
    expect(periods.length).toBe(1);
    expect(periods[0].dwellMin).toBeGreaterThanOrEqual(5);
    expect(periods[0].wanderRadiusM).toBeLessThan(50);
  });
});
describe('relocation — two places are two stops, however the drive between them was sampled', () => {
  const TG = { lat: 34.98, lng: -119.97 };
  const DINER = { lat: 35.03, lng: -119.98 };
  const t0 = Date.parse('2026-11-07T16:53:00Z');
  const at = (p: { lat: number; lng: number }, m: number, o: Partial<Fix> = {}): Fix => ({ ...p, tMs: t0 + min(m), activity: 'still', accuracyM: 30, ...o });
  const awayStops = (fixes: Fix[]) => {
    const batch = runLocationEngine(fixes, cfg, HOME).periods.filter(p => p.meaningful && !p.atHome);
    const live = replayIncremental(fixes, cfg, HOME).filter(p => p.meaningful && !p.atHome);
    expect(live).toEqual(batch);
    return batch;
  };
  const near = (p: { centroid: { lat: number; lng: number } }, q: { lat: number; lng: number }) => haversineM(p.centroid.lat, p.centroid.lng, q.lat, q.lng);
  const leave = (from: number): Fix[] => [at({ lat: 35.031, lng: -119.984 }, from), at({ lat: 35.032, lng: -119.987 }, from + 1), at({ lat: 35.04, lng: -120.03 }, from + 6), at({ lat: 35.05, lng: -120.05 }, from + 9)];
  const gym = Array.from({ length: 16 }, (_, i) => at(TG, i * 2, { accuracyM: 100 }));
  const diner = (start: number) => Array.from({ length: 16 }, (_, i) => at(DINER, start + i * 3));

  it('Saturday: the gym and the diner are two stops, each where it was, not one at the midpoint', () => {
    const fixes = [...gym, at({ lat: 35.0298, lng: -119.9795 }, 63, { accuracyM: 4, activity: 'in_vehicle' }), ...diner(64), ...leave(110)];
    const stops = awayStops(fixes);
    expect(stops.length).toBe(2);
    expect(near(stops[0], TG)).toBeLessThan(50);
    expect(near(stops[1], DINER)).toBeLessThan(50);
    expect(stops[0].exitReason).toBe('relocated');
    expect(stops[0].endMs).toBe(t0 + min(30));
    expect(stops.every(s => s.wanderRadiusM < 100)).toBe(true);
  });

  it('a longer silent drive, where the jump reads as static, still splits them', () => {
    const fixes = [...gym, ...diner(100), ...leave(150)];
    const stops = awayStops(fixes);
    expect(stops.map(s => Math.round(near(s, s === stops[0] ? TG : DINER)) < 50)).toEqual([true, true]);
  });

  it('one stray far fix at a stop does not split it', () => {
    const fixes = [...gym.slice(0, 8), at(DINER, 15, { accuracyM: 30 }), ...gym.slice(8), ...leave(40)];
    const stops = awayStops(fixes);
    expect(stops.length).toBe(1);
    expect(near(stops[0], TG)).toBeLessThan(50);
  });
  const strolling = (fixes: Fix[]) => fixes.slice(1).every((f, i) => classifyInstant(fixes[i], f, cfg) === 'static');
  it('two slow laps of a 280 m-wide field stay one stop', () => {
    const r = 140, m = 111_000;
    const lap = Array.from({ length: 44 }, (_, i) => { const a = i * 0.29; return at({ lat: TG.lat + (r * Math.sin(a)) / m, lng: TG.lng + (r * (1 - Math.cos(a))) / (m * Math.cos(TG.lat * Math.PI / 180)) }, i * 3); });
    expect(strolling(lap)).toBe(true);
    const stops = awayStops([...lap, ...leave(140)]);
    expect(stops.length).toBe(1);
    expect(stops[0].wanderRadiusM).toBeGreaterThan(120);
  });
  it('a slow walk to the far end of a 280 m field and back stays one stop', () => {
    const out = Array.from({ length: 16 }, (_, i) => at({ lat: TG.lat + (Math.min(i, 15 - i) * 37) / 111_000, lng: TG.lng }, i * 3));
    expect(strolling(out)).toBe(true);
    expect(awayStops([...out, ...leave(50)]).length).toBe(1);
  });

  it('far fixes that never settle in one place do not open a new stop', () => {
    const scattered = [0, 1, 2, 3].map(k => at({ lat: 34.995 + k * 0.01, lng: -119.97 }, 31 + k * 2));
    const stops = awayStops([...gym, ...scattered, ...leave(45)]);
    expect(stops.length).toBe(1);
    expect(near(stops[0], TG)).toBeLessThan(50);
  });

  it('state saved before the fix (no awayBuf) still folds', () => {
    const { awayBuf: _a, ...old } = emptyState();
    expect(() => processFix(at(TG, 0), old as any, cfg, HOME)).not.toThrow();
  });
});
