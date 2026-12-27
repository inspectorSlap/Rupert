import { describe, it, expect } from 'vitest';
import { replaySolarNight, summarizeNightFromEvents, firingMinutesPath, type SolarReading } from '../src/research/solar-overnight';
import { thresholdEvents } from '../src/signals/threshold-events';
import type { ThresholdRule } from '../src/scripts/types';

const rule = (r: Partial<ThresholdRule> & Pick<ThresholdRule, 'id' | 'dataPoint'>): ThresholdRule => ({
  label: r.id, severity: 'warning', ...r,
} as ThresholdRule);

const RULES: ThresholdRule[] = [
  rule({ id: 'kp-elevated',    dataPoint: 'kp',             fireWhen: '>=', fireValue: '5'   as any, clearWhen: '<',  clearValue: '4'   as any, sustainMinutes: '30' as any, cooldownMinutes: '120' as any }),
  rule({ id: 'bz-sustained',   dataPoint: 'bz',             fireWhen: '<=', fireValue: '-5'  as any, clearWhen: '>',  clearValue: '-1'  as any, sustainMinutes: '45' as any, cooldownMinutes: '180' as any }),
  rule({ id: 'solar-wind-high', dataPoint: 'solarWindSpeed', fireWhen: '>',  fireValue: '600' as any, clearWhen: '<=', clearValue: '500' as any, sustainMinutes: '0'  as any, cooldownMinutes: '180' as any }),
];

const T0 = Date.parse('2026-10-09T03:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);

const series = (dataPoint: string, from: number, to: number, step: number, fn: (m: number) => number): SolarReading[] => {
  const out: SolarReading[] = [];
  for (let m = from; m <= to; m += step) out.push({ at: at(m), dataPoint, value: fn(m) });
  return out;
};

describe('replaySolarNight — the signal hysteresis, not a raw sample', () => {
  it('sustained southward Bz: sustains 45 min, then fires; firing minutes are counted inside the window', () => {
    const night = replaySolarNight({
      readings: [...series('bz', 0, 240, 3, () => -6), ...series('kp', 0, 240, 30, () => 2), ...series('solarWindSpeed', 0, 240, 3, () => 400)],
      rules: RULES, windowStart: at(0), windowEnd: at(240),
    });
    const bz = night.rules['bz-sustained'];
    expect(bz.fires).toBe(1);
    expect(bz.sustainingMinutes).toBeGreaterThanOrEqual(45);
    expect(bz.sustainingMinutes).toBeLessThanOrEqual(48);
    expect(bz.firingMinutes).toBeGreaterThanOrEqual(190);
    expect(bz.stateAtEnd).toBe('firing');
    expect(night.rules['kp-elevated'].firingMinutes).toBe(0);
  });

  it('a positive blip AFTER the window does not erase the night (the 2026-10-09 shape)', () => {
    const bzFn = (m: number) => (m <= 300 ? -6 : 2.81);
    const night = replaySolarNight({
      readings: series('bz', 0, 360, 3, bzFn),
      rules: RULES, windowStart: at(0), windowEnd: at(300),
    });
    expect(night.rules['bz-sustained'].firingMinutes).toBeGreaterThan(240);
    expect(night.rules['bz-sustained'].stateAtEnd).toBe('firing');
  });

  it('state entering the window is real: a fire during warm-up counts from the first window minute', () => {
    const night = replaySolarNight({
      readings: series('bz', -120, 120, 3, () => -7),
      rules: RULES, windowStart: at(0), windowEnd: at(120),
    });
    expect(night.rules['bz-sustained'].stateAtStart).toBe('firing');
    expect(night.rules['bz-sustained'].firingMinutes).toBe(120);
  });

  it('hysteresis: a dip back above the fire value but below the clear value keeps firing', () => {
    const night = replaySolarNight({
      readings: series('bz', 0, 180, 3, m => (m < 60 ? -6 : -3)),
      rules: RULES, windowStart: at(0), windowEnd: at(180),
    });
    expect(night.rules['bz-sustained'].stateAtEnd).toBe('firing');
  });

  it('records every threshold break with time, value and limit — including suppressed ones during cooldown', () => {
    const bzFn = (m: number) => (m < 60 ? -6 : m < 90 ? 0 : -6);
    const night = replaySolarNight({
      readings: series('bz', 0, 150, 3, bzFn),
      rules: RULES, windowStart: at(0), windowEnd: at(150),
    });
    const bzBreaks = night.events.filter(e => e.kind === 'break' && e.ruleId === 'bz-sustained');
    expect(bzBreaks.map(b => b.limit)).toEqual(['clear', 'fire']);
    const suppressed = bzBreaks.find(b => b.limit === 'fire');
    expect(suppressed).toMatchObject({ value: -6, previousValue: 0, to: 'cooling', limits: { fireWhen: '<=', fireValue: '-5', clearWhen: '>', clearValue: '-1' } });
    expect(night.events.some(e => e.kind === 'transition' && e.ruleId === 'bz-sustained' && e.from === 'firing' && e.to === 'cooling')).toBe(true);
  });

  it('evaluates at the SIGNAL\'s run times: sub-hour dips the hourly signal never saw do not reset its sustain', () => {
    const bzFn = (m: number) => (m % 30 >= 20 && m % 30 < 24 ? -3 : -6);
    const readings = series('bz', 0, 240, 2, bzFn);
    const hourly = [0, 60, 120, 180, 240].map(m => at(m + 1));
    const live = replaySolarNight({ readings, rules: RULES, windowStart: at(0), windowEnd: at(240), evalTimes: hourly });
    const fullRes = replaySolarNight({ readings, rules: RULES, windowStart: at(0), windowEnd: at(240) });
    expect(live.rules['bz-sustained'].fires).toBe(1);
    expect(live.events.find(e => e.kind === 'transition' && e.to === 'firing')?.at).toBe(at(61).toISOString());
    expect(fullRes.rules['bz-sustained'].fires).toBe(0);
    expect(live.events.filter(e => e.kind === 'break' && e.ruleId === 'bz-sustained').length).toBe(0);
    expect(fullRes.events.filter(e => e.kind === 'break' && e.ruleId === 'bz-sustained' && e.limit === 'fire').length).toBeGreaterThan(1);
  });

  it('solar wind fires immediately (sustain 0) and reports coverage per input', () => {
    const night = replaySolarNight({
      readings: series('solarWindSpeed', 0, 60, 3, m => (m >= 30 ? 650 : 450)),
      rules: RULES, windowStart: at(0), windowEnd: at(60),
    });
    expect(night.rules['solar-wind-high'].fires).toBe(1);
    expect(night.rules['solar-wind-high'].firingMinutes).toBe(30);
    expect(night.readingsInWindow.solarWindSpeed).toBe(21);
    expect(firingMinutesPath('bz-sustained')).toBe('solar.bz-sustained.firingMin');
  });
});

describe('thresholdEvents — the shared live/replay record', () => {
  const r = RULES[1];
  const st = (state: string, lastValue: number | null) => ({ state, lastValue } as any);
  it('a transition carries from/to, value, previous value and the limits', () => {
    const ev = thresholdEvents([r], { 'bz-sustained': st('sustaining', -6) }, { 'bz-sustained': st('firing', -7) }, { bz: -7 }, at(0));
    expect(ev).toEqual([{ at: at(0).toISOString(), ruleId: 'bz-sustained', dataPoint: 'bz', kind: 'transition', from: 'sustaining', to: 'firing',
      value: -7, previousValue: -6, limits: { fireWhen: '<=', fireValue: '-5', clearWhen: '>', clearValue: '-1', sustainMinutes: '45', cooldownMinutes: '180' } }]);
  });
  it('a break is recorded even when the state does not move (cooling suppresses the re-fire)', () => {
    const ev = thresholdEvents([r], { 'bz-sustained': st('cooling', -0.5) }, { 'bz-sustained': st('cooling', -6) }, { bz: -6 }, at(0));
    expect(ev).toMatchObject([{ kind: 'break', limit: 'fire', to: 'cooling', value: -6, previousValue: -0.5 }]);
  });
  it('absent data and an unknown previous value produce nothing', () => {
    expect(thresholdEvents([r], {}, {}, {}, at(0))).toEqual([]);
    expect(thresholdEvents([r], {}, { 'bz-sustained': st('armed', -6) }, { bz: -6 }, at(0))).toEqual([]);
  });
});

describe('summarizeNightFromEvents — recorded and replayed nights agree', () => {
  it('summarizing the replay\'s own recorded transitions reproduces the replay\'s numbers', () => {
    const bzFn = (m: number) => (m < 30 ? -7 : m < 120 ? 0.5 : m < 240 ? -6.5 : -2);
    const readings = [
      ...series('bz', -180, 360, 3, bzFn),
      ...series('kp', -180, 360, 30, m => (m > 60 && m < 200 ? 5.33 : 3)),
      ...series('solarWindSpeed', -180, 360, 3, m => (m > 150 && m < 260 ? 640 : 450)),
    ];
    const hourly = Array.from({ length: 10 }, (_, i) => at(-180 + i * 60 + 2));
    const warm = replaySolarNight({ readings, rules: RULES, windowStart: at(-180), windowEnd: at(360), evalTimes: hourly });
    const night = replaySolarNight({ readings, rules: RULES, windowStart: at(0), windowEnd: at(360), evalTimes: hourly });
    const fromRecord = summarizeNightFromEvents({ transitions: warm.events, rules: RULES, windowStart: at(0), windowEnd: at(360) });
    for (const r of RULES) {
      expect(fromRecord[r.id].firingMinutes).toBe(night.rules[r.id].firingMinutes);
      expect(fromRecord[r.id].sustainingMinutes).toBe(night.rules[r.id].sustainingMinutes);
      expect(fromRecord[r.id].fires).toBe(night.rules[r.id].fires);
      expect(fromRecord[r.id].stateAtStart).toBe(night.rules[r.id].stateAtStart);
      expect(fromRecord[r.id].stateAtEnd).toBe(night.rules[r.id].stateAtEnd);
    }
    expect(night.rules['bz-sustained'].firingMinutes).toBeGreaterThan(0);
  });
});
