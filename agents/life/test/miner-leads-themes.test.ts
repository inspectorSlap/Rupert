import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
vi.mock('../src/platform/lens-call', () => ({ lensCall: vi.fn() }));
import { findLeads, dataGaps, groupLeadsByTheme, themeOf, type SeriesMap, type Lead, type LeadKind } from '../src/miner/leads';
import { writerSystem, type WriterInput } from '../src/miner/writer';
import type { Gathered } from '../src/miner/gather';

const D = '2026-10-12';
function base(over: Partial<Gathered> = {}): Gathered {
  return {
    date: D, asOf: `${D}T11:00:00Z`,
    sleep: { score: 81, totalMinutes: 438, deepMinutes: 53, remMinutes: 138, efficiencyPct: 90, restlessness: 18, scoreTrend: null, contributors: [], startTime: null, endTime: null, wakeConfirmedEnd: `${D}T10:47:00Z`, hasStages: true },
    hrv: { lastNights: [{ date: D, ms: 91 }, { date: '2026-10-11', ms: 103 }, { date: '2026-10-10', ms: 97 }], sevenDayAvgMs: 106, thirtyDayAvgMs: 102, weekVsMonthPct: 4, dataDate: D },
    heart: { restingHr: 52, currentHr: 56, currentHrAt: null }, recovery: { morningAlertnessStatus: 'calculated', recoveryIndex: 78 },
    steps: { yesterday: { date: '2026-10-11', steps: 2104, source: 'ultrahuman_daily' }, today: { steps: 2517, source: 'android_bridge' } },
    body: null, scripts: [], notability: [],
    weather: { now: { tempF: 57, conditions: 'clear sky', humidity: 60, readingAt: null }, today: { highF: 73, lowF: 55, uv: 4 },
      hourly: [{ at: `${D}T18:00:00Z`, when: 'Mon 2 PM', chanceOfRainPct: 80, sky: 'rain', tempF: 70, rainMm: 3.2 }],
      rain: { intensityTier: 0, nowMmH: 0, next3hMm: 0, next6hMm: 0 }, floodAlertTier: 0, ruleAlert: { summary: null, flood: null, scope: null }, alerts: [], location: { source: 'device', ageMin: 2 } },
    calendar: { today: [{ title: 'Early dismissal', when: '1:00 PM', start: `${D}T19:00:00Z`, allDay: false }],
      tomorrow: [{ title: 'Dentist', when: '9:00 AM', start: '2026-10-13T13:00:00Z', allDay: false }, { title: 'Pickup', when: '3:00 PM', start: '2026-10-13T19:00:00Z', allDay: false }] },
    work: null, workload: { health: 'red', pendingItems: 0, escalations: 0, qualityFailures: 0 },
    claudePlan: { windows: [{ label: 'Weekly · all models', percentUsed: 32, resetsAt: null, projectedAtReset: 65 }], extraUsage: 'USD 1.37 of 20 extra usage this month' },
    location: null, profile: null, lifeEvents: [], recentQuestions: [], analysis: [], solar: { firing: [], firedLast12h: [] }, feeds: [], overnight: { items: [], clearIds: [] }, errors: [],
    ...over,
  } as Gathered;
}
const rule = (id: string, state: string, extra: any = {}) => ({ id, dataPoint: 'x', fireWhen: '==', fireValue: true, clearWhen: '==', clearValue: false, state, since: null, tier: null, ...extra });

const seriesEndingOn = (pre: number[], tail: number[]): [string, number][] => {
  const day = (n: number) => { const d = new Date(`${D}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const all = [...pre, ...tail];
  return all.map((v, i) => [day(i - (all.length - 1)), v] as [string, number]);
};

function fullMorning(): { g: Gathered; leads: Lead[] } {
  const g = base({
    sleep: null,
    body: { date: D, dateLabel: 'Monday, Oct 12', weightLb: 150, bodyFatPct: null, changeLb: -35, previousDate: '2026-10-11' },
    solar: { firing: [{ rule: 'Kp severe', since: null }], firedLast12h: [] },
    workload: { health: 'green', pendingItems: 2, escalations: 0, qualityFailures: 0 },
    claudePlan: { windows: [{ label: '5-hour limit', percentUsed: 60, resetsAt: null, projectedAtReset: 95 }], extraUsage: null },
    notability: [
      { metric: 'hrv', label: 'HRV', value: 40, unit: 'ms', notable: true, level: 'unusually low', percentile: 2, baseline: { median: 100 } },
      { metric: 'solar', label: 'solar radiation', value: 0.1, unit: '', notable: false, level: 'end of range (bottom)', percentile: 1, baseline: { median: 3 } },
    ] as any,
    scripts: [
      { script: 'body-check', signal: 'body', rules: [rule('weight-up', 'firing'), rule('bodyfat-high', 'firing'), rule('waist-up', 'firing')], values: {}, config: {}, health: null },
      { script: 'daily-metrics', signal: 'sleep', rules: [rule('hr-elevated', 'armed', { dataPoint: 'restingHR', fireWhen: '>', fireValue: 65, clearWhen: '<', clearValue: 60 })], values: { restingHR: 62 }, config: {}, health: null },
    ],
  });
  const m: SeriesMap = {
    weight: { label: 'weight', signal: 'body', unit: 'lb', points: seriesEndingOn(Array.from({ length: 20 }, (_, i) => 170 + i), [185, 186, 187, 188, 150]) },
    hrv7: { label: 'HRV 7-day average', signal: 'hrv', unit: 'ms', points: seriesEndingOn(Array.from({ length: 16 }, (_, i) => 100 + (i % 5) * 5), [95, 96, 97, 98, 99]) },
  };
  return { g, leads: findLeads(g, m) };
}

const ALL_LIVE_KINDS: LeadKind[] = ['threshold', 'record', 'near', 'geomagnetic', 'outlook', 'notable', 'trend', 'plan-usage', 'workload', 'edge', 'agenda', 'weather', 'data-gap'];

describe('R4: a full morning, every lead placed, body leads beyond the old cap of 2', () => {
  it('produces all 13 live kinds from one morning', () => {
    const { leads } = fullMorning();
    expect(new Set(leads.map(l => l.kind))).toEqual(new Set(ALL_LIVE_KINDS));
  });
  it('groupLeadsByTheme places every single lead in exactly one group — none dropped', () => {
    const { leads } = fullMorning();
    const placed = groupLeadsByTheme(leads).flatMap(g => g.leads);
    expect(placed).toHaveLength(leads.length);
    expect(new Set(placed)).toEqual(new Set(leads));
  });
  it('the body group keeps more than 2 investigate:true leads — the old MAX_BODY_INVESTIGATIONS cap does not apply', () => {
    const { leads } = fullMorning();
    const body = groupLeadsByTheme(leads).find(g => g.theme === 'body')!;
    const investigated = body.leads.filter(l => l.investigate);
    expect(investigated.length).toBeGreaterThan(2);
    expect(investigated.every(l => l.signal === 'body')).toBe(true);
    expect(investigated.map(l => l.id)).toEqual(expect.arrayContaining(['threshold:weight-up', 'threshold:bodyfat-high', 'threshold:waist-up', 'record:weight']));
  });
});

describe('R2: busyness-work and the label-only other bucket', () => {
  const { leads } = fullMorning();
  const byKind = (k: LeadKind) => leads.find(l => l.kind === k)!;

  it('a plan-usage lead and a workload lead both classify as busyness-work, not physical-exertion', () => {
    expect(themeOf(byKind('plan-usage'))).toBe('busyness-work');
    expect(themeOf(byKind('workload'))).toBe('busyness-work');
    expect(themeOf(byKind('plan-usage'))).not.toBe('physical-exertion');
  });
  it('an agenda lead classifies as other and is never investigated', () => {
    const agenda = leads.filter(l => l.kind === 'agenda');
    expect(agenda.length).toBeGreaterThan(0);
    for (const a of agenda) {
      expect(themeOf(a)).toBe('other');
      expect(a.investigate).toBe(false);
    }
  });
});

describe('R3: other-bucket leads still reach the writer as context', () => {
  const { g, leads } = fullMorning();
  const agenda = leads.find(l => l.kind === 'agenda')!;
  const gap = leads.find(l => l.kind === 'data-gap')!;
  const overCapLead = leads.find(l => l.kind === 'threshold')!;
  const input = (): WriterInput => ({ gathered: g, leads, investigations: [], overCap: [overCapLead], partial: dataGaps(g), failures: [] });
  const section = (sys: string, from: string, to: string) => {
    const start = sys.indexOf(from);
    expect(start).toBeGreaterThanOrEqual(0);
    return sys.slice(start, sys.indexOf(to, start));
  };

  it('the agenda lead is stated under STATED DIRECTLY, the data gap through the PARTIAL line', () => {
    const sys = writerSystem(input());
    expect(themeOf(agenda)).toBe('other');
    expect(themeOf(gap)).toBe('other');
    expect(section(sys, 'STATED DIRECTLY', 'NOT INVESTIGATED TODAY')).toContain(`- [agenda] ${agenda.summary}`);
    expect(section(sys, 'PARTIAL (', 'FAILURES')).toContain('- no sleep record for last night');
  });
  it('neither the agenda nor the data-gap lead appears in the NOT INVESTIGATED TODAY block', () => {
    const sys = writerSystem(input());
    const notInvestigated = section(sys, 'NOT INVESTIGATED TODAY', 'QUESTIONS ALREADY ASKED');
    expect(notInvestigated).toContain(overCapLead.summary);
    expect(notInvestigated).not.toContain(agenda.summary);
    expect(notInvestigated).not.toContain('no sleep record for last night');
  });
});
