import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { episodeDecision } from '../src/signals/processor';
import { rainIntensityOf, floodAlertTier } from '../src/scripts/weather-check';
import { mergeAlerts } from '../src/environment/adapters/openweather';

const TIERS = {
  'high-rain':    { tier: 1, escalationGroup: 'rain' },
  'rain-heavy':   { tier: 2, escalationGroup: 'rain' },
  'rain-extreme': { tier: 3, escalationGroup: 'rain' },
  'flood-alert':  { tier: 1, escalationGroup: 'flood' },
  'flood-watch':  { tier: 2, escalationGroup: 'flood' },
  'flood-warning':{ tier: 3, escalationGroup: 'flood' },
};
const fire = (ruleId: string, severity = 'warning') => ({ ruleId, label: ruleId, dataPoint: 'x', value: 1, severity });
const firing = (...ids: string[]) => Object.fromEntries(ids.map(i => [i, { state: 'firing' }]));
const at = (hhmm: string) => new Date(`2026-10-11T${hhmm}:00-04:00`);

describe('replay 2026-10-11: rain and flood escalation get through', () => {
  const d1 = episodeDecision(null, [fire('high-rain')], firing('high-rain'), false, at('06:30'), TIERS);
  it('06:30 light rain announces and opens the episode', () => {
    expect(d1.announce.flat().map(f => f.ruleId)).toEqual(['high-rain']);
  });
  const d2 = episodeDecision(d1.episode!, [fire('rain-heavy')], firing('high-rain', 'rain-heavy'), false, at('12:45'), TIERS);
  it('12:45 heavy rain ESCALATES through the open light-rain episode', () => {
    expect(d2.announce.flat().map(f => f.ruleId)).toEqual(['rain-heavy']);
    expect(d2.escalation).toBe(true);
  });
  const d3 = episodeDecision(d2.episode!, [fire('flood-alert')], firing('high-rain', 'rain-heavy', 'flood-alert'), false, at('17:21'), TIERS);
  it('17:21 the Flood Advisory announces — a new group is new information, never a duplicate', () => {
    expect(d3.announce.flat().map(f => f.ruleId)).toEqual(['flood-alert']);
  });
  const d4 = episodeDecision(d3.episode!, [fire('rain-heavy')], firing('high-rain', 'rain-heavy', 'flood-alert'), false, at('18:00'), TIERS);
  it('a repeat of an already-announced tier is suppressed (the duplicate, not the subject)', () => {
    expect(d4.announce).toEqual([]);
    expect(d4.suppressed.map(f => f.ruleId)).toEqual(['rain-heavy']);
  });
  const d5 = episodeDecision(d3.episode!, [fire('flood-warning', 'critical')], firing('flood-warning'), false, at('18:30'), TIERS);
  it('a Flood Warning escalates the flood group', () => {
    expect(d5.announce.flat().map(f => f.ruleId)).toEqual(['flood-warning']);
  });
  it('without tiers (the old behaviour) heavy rain at "warning" would have been swallowed — the bug, pinned', () => {
    const old = episodeDecision(d1.episode!, [fire('rain-heavy')], firing('high-rain', 'rain-heavy'), false, at('12:45'), {});
    expect(old.announce).toEqual([]);
  });
});

describe('rain intensity from OpenWeather condition codes', () => {
  it.each([[500, 1], [501, 2], [502, 3], [503, 4], [504, 5], [522, 3], [202, 3], [800, 0], [null, 0]])('code %s → %s', (code, want) => {
    expect(rainIntensityOf(code)).toBe(want);
  });
});

describe('flood alert tiers by NWS event type (not NWS severity)', () => {
  it.each([
    ['Flood Advisory', 1], ['Coastal Flood Statement', 1], ['Hydrologic Outlook', 1],
    ['Flood Watch', 2], ['Flash Flood Watch', 2], ['Flood Warning', 3], ['Coastal Flood Warning', 3],
    ['Flash Flood Warning', 4], ['Wind Advisory', 0], ['Heat Advisory', 0],
  ])('%s → %s', (event, want) => expect(floodAlertTier({ event })).toBe(want));
  it('a Flash Flood Emergency (tagged in the text) → 5', () => {
    expect(floodAlertTier({ event: 'Flash Flood Warning', description: 'FLASH FLOOD EMERGENCY for northeastern Example State' })).toBe(5);
  });
  it('the real 10-11 alert ("Minor" Flood Advisory) is tier 1 — it fires', () => {
    expect(floodAlertTier({ event: 'Flood Advisory', description: 'Flood Advisory issued October 11 at 5:21PM EDT until October 11 at 8:00PM EDT by NWS Westfield NY' })).toBe(1);
  });
});

describe('alert sources', () => {
  it('NWS point alert wins over the OWM copy of the same event', () => {
    const m = mergeAlerts([{ event: 'Flood Advisory', source: 'owm' }], [{ event: 'Flood Advisory', source: 'nws' }, { event: 'Flood Watch', source: 'nws' }]);
    expect(m.map(a => `${a.event}:${a.source}`).sort()).toEqual(['Flood Advisory:nws', 'Flood Watch:nws']);
  });
});
