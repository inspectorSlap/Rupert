import { describe, it, expect } from 'vitest';
import { subjectOf, decideDelivery } from '../src/comms/delivery-gate';

describe('subjectOf — classify a delivery to a cooldown subject (headline-scoped)', () => {
  it('classifies weather / flood', () => {
    expect(subjectOf('Flood Watch & Rain This Morning: plan the commute')).toBe('weather');
    expect(subjectOf('Heavy Rain & Flood Risk')).toBe('weather');
  });
  it('classifies solar BEFORE weather (so "geomagnetic storm" is solar, not weather)', () => {
    expect(subjectOf('Geomagnetic Storm — elevated solar wind')).toBe('solar');
    expect(subjectOf('Kp 5 storm elevated')).toBe('solar');
  });
  it('classifies sleep / hrv / body', () => {
    expect(subjectOf('Poor sleep: score 57 below par')).toBe('sleep');
    expect(subjectOf('Low HRV — recovery deficit today')).toBe('hrv');
    expect(subjectOf('Weight up 4 lb: day-over-day')).toBe('body');
  });
  it('does NOT classify by a subject buried past the headline', () => {
    const s = subjectOf('Poor Sleep & Low HRV: recovery deficit; also rain expected this afternoon');
    expect(s).not.toBe('weather');           // the buried "rain" did not hijack it
    expect(['sleep', 'hrv']).toContain(s);    // classified by a headline word (hrv wins by check order)
  });
  it('returns null when nothing matches', () => {
    expect(subjectOf('Meeting with Dana moved to 3pm')).toBeNull();
  });
});

describe('decideDelivery — deliver iff no active cooldown window', () => {
  const COOLDOWN = 120 * 60_000;
  const t0 = 1_000_000_000_000;

  it('first delivery (no prior state) delivers and opens a window', () => {
    const d = decideDelivery(undefined, t0, COOLDOWN);
    expect(d.deliver).toBe(true);
    expect(d.nextCooldownUntilMs).toBe(t0 + COOLDOWN);
  });

  it('a second delivery INSIDE the window is suppressed and keeps the original window', () => {
    const prev = { cooldownUntilMs: t0 + COOLDOWN };
    const d = decideDelivery(prev, t0 + 60 * 60_000, COOLDOWN); // 60 min later, within 120
    expect(d.deliver).toBe(false);
    expect(d.nextCooldownUntilMs).toBe(t0 + COOLDOWN); // window not extended by a suppressed hit
  });

  it('a delivery AFTER the window delivers and opens a fresh window', () => {
    const prev = { cooldownUntilMs: t0 + COOLDOWN };
    const later = t0 + COOLDOWN + 1;
    const d = decideDelivery(prev, later, COOLDOWN);
    expect(d.deliver).toBe(true);
    expect(d.nextCooldownUntilMs).toBe(later + COOLDOWN);
  });

  it('the exact 2026-09-13 flood timeline: fire at t0, re-narrations at +60/+90 → only t0 delivers', () => {
    let state: { cooldownUntilMs?: number } | undefined;
    const results: boolean[] = [];
    for (const min of [0, 60, 90]) {           // t0 fire, then two ambient re-narrations
      const d = decideDelivery(state, t0 + min * 60_000, COOLDOWN);
      results.push(d.deliver);
      if (d.deliver) state = { cooldownUntilMs: d.nextCooldownUntilMs };
    }
    expect(results).toEqual([true, false, false]); // 1 push, 2 suppressed → routed to brief
  });
});
