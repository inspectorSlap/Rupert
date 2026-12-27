import { describe, it, expect } from 'vitest';
import { isSevereAlert } from '../src/scripts/weather-check';

describe('isSevereAlert — life-safety warning gate', () => {
  it('classifies genuine life-safety WARNINGS as severe', () => {
    for (const e of [
      'Tornado Warning',
      'Flash Flood Warning',
      'Severe Thunderstorm Warning',
      'Extreme Wind Warning',
      'Hurricane Warning',
      'Blizzard Warning',
      'Ice Storm Warning',
      'Snow Squall Warning',
      'Winter Storm Warning',
    ]) {
      expect(isSevereAlert(e), e).toBe(true);
    }
  });

  it('does NOT classify an areal/river Flood Warning as severe (the 9/17 Saddle River case)', () => {
    expect(isSevereAlert('Flood Warning')).toBe(false);
  });

  it('does NOT classify Watches / Advisories / Statements as severe', () => {
    for (const e of [
      'Flood Watch',
      'Coastal Flood Advisory',
      'Areal Flood Advisory',
      'Heat Advisory',
      'Special Weather Statement',
      'Dense Fog Advisory',
      'Frost Advisory',
    ]) {
      expect(isSevereAlert(e), e).toBe(false);
    }
  });

  it('is case-insensitive and null/undefined-safe', () => {
    expect(isSevereAlert('flash flood warning')).toBe(true);
    expect(isSevereAlert('TORNADO WARNING')).toBe(true);
    expect(isSevereAlert(null)).toBe(false);
    expect(isSevereAlert(undefined)).toBe(false);
    expect(isSevereAlert('')).toBe(false);
  });
});

import { activeAlerts } from '../src/environment/adapters/openweather';
import { weatherCheckScript } from '../src/scripts/weather-check';

describe('expired alerts never reach Rupert', () => {
  const watch = { event: 'Severe Thunderstorm Watch', issuer: 'NWS Upton NY', start: 1792180920, end: 1792202400, source: 'owm' };
  const oct30 = Math.floor(new Date('2026-10-30T10:30:00Z').getTime() / 1000);
  it('the 10-16 watch is dropped on 10-30', () => {
    expect(activeAlerts([watch], oct30)).toEqual([]);
  });
  it('an alert still in effect, or with no end time, is kept', () => {
    expect(activeAlerts([watch], 1792190000)).toHaveLength(1);
    expect(activeAlerts([{ event: 'Flood Watch', start: 1, end: null }], oct30)).toHaveLength(1);
  });
  it('the weather check reports no alert when the only alert has ended', async () => {
    const reading = { value: 64, metadata: { alerts: [watch], hourlyForecast: [{ precipProbability: 0, precipAmountMm: 0, temp: 64 }] } };
    const r = await weatherCheckScript({ now: new Date('2026-10-30T13:45:00Z'), getLatestReading: async () => reading } as any);
    expect(r.hasAlerts).toBe(false);
    expect(r.alertSummary).toBeNull();
  });
});
