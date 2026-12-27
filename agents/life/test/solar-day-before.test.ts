import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { summarizeNightFromEvents } from '../src/research/solar-overnight';
import { dailySolar } from '../src/signals/derive/daily';
import { kpForecastPeak } from '../src/signals/solar-view';
const transitions = [
  { at: '2026-11-18T23:14:08.191Z', ruleId: 'bz-sustained', from: 'armed', to: 'sustaining' },
  { at: '2026-11-19T00:14:11.428Z', ruleId: 'bz-sustained', from: 'sustaining', to: 'firing' },
  { at: '2026-11-19T01:15:20.259Z', ruleId: 'bz-sustained', from: 'firing', to: 'cooling' },
  { at: '2026-11-19T03:16:08.513Z', ruleId: 'kp-elevated', from: 'armed', to: 'sustaining' },
  { at: '2026-11-19T04:18:10.803Z', ruleId: 'bz-sustained', from: 'cooling', to: 'armed' },
  { at: '2026-11-19T04:18:10.803Z', ruleId: 'kp-elevated', from: 'sustaining', to: 'firing' },
  { at: '2026-11-19T06:22:03.342Z', ruleId: 'kp-elevated', from: 'firing', to: 'cooling' },
  { at: '2026-11-19T08:24:05.336Z', ruleId: 'kp-elevated', from: 'cooling', to: 'armed' },
].map(t => ({ ...t, kind: 'transition' as const })) as any[];
const rules = [
  { id: 'bz-sustained', label: 'Sustained southward Bz', dataPoint: 'bz' },
  { id: 'kp-elevated', label: 'Elevated geomagnetic activity', dataPoint: 'kp' },
] as any[];
const prevWake = new Date('2026-11-18T11:30:00Z');
const sleepStart = new Date('2026-11-19T04:10:00Z');
const wake = new Date('2026-11-19T11:30:00Z');

describe('the day before the sleep (previous wake → sleep start)', () => {
  const sleep = summarizeNightFromEvents({ transitions, rules, windowStart: sleepStart, windowEnd: wake });
  const day = summarizeNightFromEvents({ transitions, rules, windowStart: prevWake, windowEnd: sleepStart });

  it('the sleep window alone sees only Kp: the gap the card fell into', () => {
    expect(sleep['kp-elevated'].firingMinutes).toBe(124);
    expect(sleep['bz-sustained'].firingMinutes).toBe(0);
  });
  it('the day before carries the Bz alert: one fire, 61 minutes', () => {
    expect(day['bz-sustained'].fires).toBe(1);
    expect(day['bz-sustained'].firingMinutes).toBe(61);
    expect(day['kp-elevated'].firingMinutes).toBe(0);
  });
});

describe('the bedtime Kp forecast', () => {
  const slots = [
    { time: '2026-11-19T03:00:00', kp: 3 },
    { time: '2026-11-19T06:00:00', kp: 5.33 },
    { time: '2026-11-20T00:00:00', kp: 4 },
    { time: '2026-11-20T06:00:00', kp: 7 },
  ];
  it('peaks over the 24 h after issue, counting the slot in progress', () => {
    expect(kpForecastPeak(slots, '2026-11-19T04:00:00Z', 24)).toBe(5.33);
    expect(kpForecastPeak(slots.slice(0, 1), '2026-11-19T04:00:00Z', 24)).toBe(3);
  });
  it('no slot inside → null, never 0', () => {
    expect(kpForecastPeak([], '2026-11-19T04:00:00Z', 24)).toBeNull();
    expect(kpForecastPeak(slots.slice(3), '2026-11-18T00:00:00Z', 24)).toBeNull();
  });
  it('the solar daily rollup carries it, with when it was issued', () => {
    const base = { kp: [2], bz: [-1], wind: [400], bzRules: [], ruleNights: null };
    const withFc = dailySolar({ ...base, kpForecast: { issuedAt: '2026-11-19T04:00:00Z', slots } });
    expect(withFc.kpForecastPeak24h).toBe(5.33);
    expect(withFc.kpForecastIssuedAt).toBe('2026-11-19T04:00:00Z');
    const without = dailySolar(base);
    expect(without.kpForecastPeak24h).toBeNull();
    expect(without.kpForecastIssuedAt).toBeNull();
  });
});
