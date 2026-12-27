vi.mock('../src/profile/settings', async (original) => {
  const { settings } = await original<typeof import('../src/profile/settings')>();
  return { settings: { ...settings, static: { ...settings.static, timezone: 'America/New_York' }, stepInstrumentChange: '2026-09-01' } };
});
import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
import { findLeads, dataGaps, STEPS_INSTRUMENT_CHANGE, metricKey, themeOf, groupLeadsByTheme, THEMES, type SeriesMap, type Lead, type LeadKind, type Theme } from '../src/miner/leads';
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
const ids = (g: Gathered, m: SeriesMap = {}, o = {}) => findLeads(g, m, o).map(l => l.id);

describe('threshold / near', () => {
  const g = base({ scripts: [
    { script: 'hrv-analysis', signal: 'HRV Analysis', rules: [rule('hrv-baseline-drop-mild', 'firing')], values: {}, config: {}, health: null },
    { script: 'daily-metrics', signal: 'Daily Metrics', rules: [rule('new-weight-reading', 'firing'), rule('steps-day-report', 'firing')], values: {}, config: {}, health: null },
    { script: 'solar-storm', signal: 'Solar Storm Alert', rules: [rule('kp-severe', 'firing')], values: {}, config: {}, health: null },
  ] });
  it('a firing rule on an active signal is a lead', () => expect(ids(g)).toContain('threshold:hrv-baseline-drop-mild'));
  it('bookkeeping rules never are', () => { expect(ids(g)).not.toContain('threshold:new-weight-reading'); expect(ids(g)).not.toContain('threshold:steps-day-report'); });
  it('solar never comes through threshold (it has its own kind)', () => expect(ids(g)).not.toContain('threshold:kp-severe'));
  it('A: an HRV rule lead carries the last 3 nights + 7/30-day averages', () => {
    const l = findLeads(g, {}).find(x => x.id === 'threshold:hrv-baseline-drop-mild')!;
    expect((l.facts.hrv as any).lastNights.map((n: any) => n.ms)).toEqual([91, 103, 97]);
    expect((l.facts.hrv as any).sevenDayAvgMs).toBe(106);
  });
  it('rule states are skipped when not current (an old date from fresh reads)', () => expect(ids(g, {}, { rulesCurrent: false }).some(i => i.startsWith('threshold:'))).toBe(false));
  it('near: a numeric value inside the clear→fire band', () => {
    const g2 = base({ scripts: [{ script: 'daily-metrics', signal: 'Daily Metrics', rules: [rule('hr-elevated', 'armed', { dataPoint: 'restingHR', fireWhen: '>', fireValue: 65, clearWhen: '<', clearValue: 60 })], values: { restingHR: 62 }, config: {}, health: null }] });
    expect(ids(g2)).toContain('near:hr-elevated');
  });
});

describe('record (B: steps whole history, flagged across the instrument change)', () => {
  const pts = (n: number, from: string, v: number): [string, number][] => Array.from({ length: n }, (_, i) => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i); return [d.toISOString().slice(0, 10), v + i]; });
  it('a new steps low compared with a Samsung-era low is flagged', () => {
    const m: SeriesMap = { steps: { label: "yesterday's steps", signal: 'steps', unit: 'steps', points: [['2025-06-01', 2500], ...pts(20, '2026-09-10', 5000), ['2026-10-11', 2104]] } };
    const l = findLeads(base(), m).find(x => x.id === 'record:steps')!;
    expect(l.facts.crossesInstrumentChange).toBe(true);
    expect(l.summary).toMatch(/instrument change/);
    expect(STEPS_INSTRUMENT_CHANGE).toBe('2026-09-01');
  });
  it('a record within the new instrument era is not flagged', () => {
    const m: SeriesMap = { steps: { label: "yesterday's steps", signal: 'steps', unit: 'steps', points: [...pts(20, '2026-09-10', 5000), ['2026-10-11', 2104]] } };
    expect(findLeads(base(), m).find(x => x.id === 'record:steps')!.facts.crossesInstrumentChange).toBeUndefined();
  });
  it('weight: a skipped weigh-in day is keyed off the body signal\'s own date, labelled with its weekday', () => {
    const m: SeriesMap = { weight: { label: 'weight', signal: 'body', unit: 'lb', points: [...pts(20, '2026-09-10', 180), ['2026-10-10', 160]] } };
    const g = base({ body: { date: '2026-10-10', dateLabel: 'Saturday, Oct 10', weightLb: 160, bodyFatPct: null, changeLb: -20, previousDate: '2026-09-29' } });
    const l = findLeads(g, m).find(x => x.id === 'record:weight')!;
    expect(l.investigate).toBe(true);
    expect(l.facts).toMatchObject({ value: 160, days: 20, date: '2026-10-10', dateLabel: 'Saturday, Oct 10' });
    expect(l.summary).toMatch(/^weight \(Saturday, Oct 10\) 160 lb is a new low across 20 days/);
  });
});

describe('geomagnetic (C)', () => {
  it('quiet → no lead', () => expect(ids(base())).not.toContain('geomagnetic'));
  it('firing now → lead', () => expect(ids(base({ solar: { firing: [{ rule: 'Kp severe', since: null }], firedLast12h: [] } }))).toContain('geomagnetic'));
  it('fired in the last 12 h → lead', () => expect(ids(base({ solar: { firing: [], firedLast12h: [{ rule: 'Sustained southward Bz', at: `${D}T03:00:00Z` }] } }))).toContain('geomagnetic'));
});

describe('data gaps (D): checked once, one line, never an alarm', () => {
  it('a full night → no gap', () => expect(dataGaps(base())).toEqual([]));
  it('lists each missing piece with its reason', () => {
    const gaps = dataGaps(base({
      hrv: { lastNights: [{ date: '2026-10-11', ms: 103 }], sevenDayAvgMs: 106, thirtyDayAvgMs: 102, weekVsMonthPct: 4, dataDate: '2026-10-11' },
      recovery: { morningAlertnessStatus: 'pending', recoveryIndex: null },
      feeds: [{ adapterId: 'openweather', status: 'error', error: 'HTTP 500', at: null }],
      errors: [{ input: 'calendar', error: 'deadline exceeded' }],
    }));
    expect(gaps).toEqual(['no nightly HRV for last night', "the ring's night is still provisional (pending)", 'openweather feed: last poll failed (HTTP 500)', "couldn't read calendar (deadline exceeded)"]);
  });
  it('the sleep script marking the night incomplete is a gap', () => {
    expect(dataGaps(base({ scripts: [{ script: 'sleep-quality', signal: 'Sleep Quality', rules: [], values: { completenessOk: false }, config: {}, health: null }] }))).toContain('the sleep script marks last night incomplete');
  });
  it('gaps become one data-gap lead, not investigated', () => {
    const l = findLeads(base({ sleep: null }), {}).find(x => x.kind === 'data-gap')!;
    expect(l.investigate).toBe(false);
    expect(l.summary).toMatch(/^Partial read — no sleep record/);
  });
});

describe('agenda, weather, outlook', () => {
  const leads = findLeads(base(), {});
  it('agenda: every event today, tomorrow before noon only', () => {
    const a = leads.filter(l => l.kind === 'agenda').map(l => l.summary);
    expect(a).toEqual(['Today 1:00 PM: Early dismissal', 'Tomorrow 9:00 AM: Dentist']);
  });
  it('weather is always a lead, stated directly', () => { const w = leads.find(l => l.kind === 'weather')!; expect(w.investigate).toBe(false); });
  it('outlook: rain forecast during an agenda event is investigated', () => {
    const o = leads.find(l => l.kind === 'outlook')!;
    expect(o.summary).toMatch(/Early dismissal: rain likely then \(80%, 3.2 mm\)/);
    expect(o.investigate).toBe(true);
  });
  it('outlook: a flood alert in effect covers every timed event today', () => {
    const g = base({ weather: { ...base().weather!, hourly: [], floodAlertTier: 1, ruleAlert: { summary: 'Flood Advisory', flood: 'Flood Advisory until 8:00 PM', scope: 'area' } } });
    expect(findLeads(g, {}).find(l => l.kind === 'outlook')!.summary).toMatch(/Flood Advisory until 8:00 PM/);
  });
});

describe('plan-usage, workload, follow-up', () => {
  it('quiet plan and empty PM queue → nothing', () => { const k = findLeads(base(), {}).map(l => l.kind); expect(k).not.toContain('plan-usage'); expect(k).not.toContain('workload'); });
  it('a limit on pace for ≥ 90% is a lead', () => expect(ids(base({ claudePlan: { windows: [{ label: '5-hour limit', percentUsed: 60, resetsAt: null, projectedAtReset: 95 }], extraUsage: null } }))).toContain('plan-usage:5-hour limit'));
  it('extra usage at ≥ 80% of its cap is a lead', () => expect(ids(base({ claudePlan: { windows: [], extraUsage: 'USD 17 of 20 extra usage this month' } }))).toContain('plan-usage:extra'));
  it('PM pending items above 0 is a lead', () => expect(ids(base({ workload: { health: 'green', pendingItems: 2, escalations: 0, qualityFailures: 0 } }))).toContain('workload:pm'));
  it('an unanswered question is not carried forward as a lead (2026-10-29)', () => expect(ids(base({ recentQuestions: [{ date: '2026-10-11', id: 'q1', text: 'Did you eat late?', answer: null }] })).some(i => i.startsWith('follow-up'))).toBe(false));
});

describe('ordering', () => {
  it('strongest first: threshold above agenda above data-gap', () => {
    const g = base({ sleep: null, scripts: [{ script: 'weather-check', signal: 'Weather Advisory', rules: [rule('flood-alert', 'firing')], values: {}, config: {}, health: null }] });
    const k = findLeads(g, {}).map(l => l.kind);
    expect(k.indexOf('threshold')).toBeLessThan(k.indexOf('agenda'));
    expect(k[k.length - 1]).toBe('data-gap');
  });
});

describe('body leads (2026-10-29: the card was mostly recovery)', () => {
  it('"resting HR" and "resting HR (low)" are one metric — the 10-29 brief investigated both', () => {
    expect(metricKey('resting HR (low)')).toBe(metricKey('resting HR'));
    expect(metricKey('RHR')).toBe('resting hr');
    expect(metricKey('deep sleep')).not.toBe(metricKey('resting HR'));
  });
  it('the near-band and notable resting-HR leads collapse to one', () => {
    const g = base({ notability: [{ metric: 'rhr', label: 'resting HR', value: 44, unit: 'bpm', notable: true, level: 'unusually low', percentile: 3, baseline: { median: 50 } } as any],
      scripts: [{ script: 'daily-metrics', signal: 'Daily Metrics', rules: [], values: { restingHR: 44 }, config: { hrLowBpm: 43 }, health: null }] });
    const rhr = findLeads(g, {}).filter(l => metricKey(l.metric) === 'resting hr');
    expect(rhr.length).toBeLessThanOrEqual(1);
  });
});

describe('themes (grouping by what a lead is about)', () => {
  const lead = (kind: LeadKind, signal: string, over: Partial<Lead> = {}): Lead => ({ id: `${kind}:${signal}`, kind, priority: 1, metric: signal, signal, investigate: false, summary: signal, facts: {}, ...over });
  const CASES: [LeadKind, string, Theme][] = [
    ['threshold', 'hrv', 'recovery'], ['record', 'steps', 'physical-exertion'], ['near', 'sleep', 'sleep'], ['geomagnetic', 'solar', 'environment'],
    ['outlook', 'weather', 'environment'], ['notable', 'hrv', 'recovery'], ['trend', 'heart-rate', 'recovery'], ['plan-usage', 'ai-usage', 'busyness-work'],
    ['workload', 'workload', 'busyness-work'], ['edge', 'body', 'body'], ['agenda', 'calendar', 'other'], ['weather', 'weather', 'environment'], ['data-gap', 'feeds', 'other'],
  ];

  it('THEMES lists exactly the seven buckets', () => {
    expect([...THEMES]).toEqual(['sleep', 'recovery', 'body', 'physical-exertion', 'busyness-work', 'environment', 'other']);
  });
  it('each of the 13 live kinds maps to its signal-based theme', () => {
    for (const [kind, signal, theme] of CASES) expect(themeOf(lead(kind, signal))).toBe(theme);
  });
  it('every LeadKind produced by findLeads on the fixture resolves to a theme', () => {
    const g = base({ sleep: null, solar: { firing: [{ rule: 'Kp severe', since: null }], firedLast12h: [] }, workload: { health: 'green', pendingItems: 2, escalations: 0, qualityFailures: 0 },
      claudePlan: { windows: [{ label: '5-hour limit', percentUsed: 60, resetsAt: null, projectedAtReset: 95 }], extraUsage: null },
      notability: [{ metric: 'body', label: 'weight', value: 180, unit: 'lb', notable: false, level: 'end of range (top)', percentile: 99, baseline: { median: 170 } } as any] });
    const kinds = new Set(findLeads(g, {}).map(l => l.kind));
    expect([...kinds]).toEqual(expect.arrayContaining(['agenda', 'weather', 'outlook', 'plan-usage', 'workload', 'geomagnetic', 'edge', 'data-gap']));
    for (const l of findLeads(g, {})) expect(THEMES).toContain(themeOf(l));
  });
  it('an edge lead on body joins the body group, with its investigate flag still false', () => {
    const edge = lead('edge', 'body', { priority: 4 });
    const bodyInvestigated = lead('threshold', 'body', { priority: 14, investigate: true });
    const groups = groupLeadsByTheme([edge, bodyInvestigated]);
    const body = groups.find(g => g.theme === 'body')!;
    expect(body.leads).toEqual([bodyInvestigated, edge]);
    expect(edge.investigate).toBe(false);
  });
  it('plan-usage and workload leads both classify as busyness-work', () => {
    expect(themeOf(lead('plan-usage', 'ai-usage'))).toBe('busyness-work');
    expect(themeOf(lead('workload', 'workload'))).toBe('busyness-work');
  });
  it('agenda and data-gap leads both classify as other, and other leads are never investigated', () => {
    const agenda = lead('agenda', 'calendar'), gap = lead('data-gap', 'feeds');
    expect(themeOf(agenda)).toBe('other');
    expect(themeOf(gap)).toBe('other');
    for (const l of findLeads(base({ sleep: null }), {})) if (themeOf(l) === 'other') expect(l.investigate).toBe(false);
  });
  it('groups every lead exactly once, strongest group first, by its top priority', () => {
    const leads = [lead('agenda', 'calendar', { priority: 3 }), lead('threshold', 'sleep', { priority: 14 }), lead('weather', 'weather', { priority: 2 }),
      lead('trend', 'heart-rate', { priority: 8 }), lead('notable', 'hrv', { priority: 9 }), lead('data-gap', 'feeds', { priority: 1 })];
    const groups = groupLeadsByTheme(leads);
    expect(groups.map(g => g.theme)).toEqual(['sleep', 'recovery', 'other', 'environment']);
    expect(groups.map(g => g.strength)).toEqual([14, 9, 3, 2]);
    const placed = groups.flatMap(g => g.leads);
    expect(placed).toHaveLength(leads.length);
    expect(new Set(placed)).toEqual(new Set(leads));
  });
  it('an empty lead list gives no groups', () => expect(groupLeadsByTheme([])).toEqual([]));
});

describe('notable and edge leads reach their theme', () => {
  const expected: Record<string, Theme> = {
    hrv: 'recovery', rhr: 'recovery', sleepScore: 'sleep', sleepMin: 'sleep', deepMin: 'sleep', remMin: 'sleep',
    efficiency: 'sleep', restless: 'sleep', stepsYday: 'physical-exertion', weightDelta: 'body',
  };
  it.each(Object.entries(expected))('notable %s → %s', (metric, theme) => {
    const g = base({ notability: [{ metric, label: metric, value: 1, unit: '', notable: true, level: 'unusually high', percentile: 99, baseline: { median: 0 } } as any] });
    const l = findLeads(g, {}).find(x => x.id === `notable:${metric}`)!;
    expect(themeOf(l)).toBe(theme);
    expect(l.investigate).toBe(true);
  });
  it('an edge lead too', () => {
    const g = base({ notability: [{ metric: 'weightDelta', label: 'scale change', value: 1, unit: 'lb', notable: false, level: 'end of range (top)', percentile: 99, baseline: { median: 0 } } as any] });
    expect(themeOf(findLeads(g, {}).find(x => x.id === 'edge:weightDelta')!)).toBe('body');
  });
});

describe('the 7-day HRV average crossing the 30-day one', () => {
  const series = (v: number[]) => ({ label: 'HRV', signal: 'hrv', unit: 'ms', points: v.map((x, i) => [`2026-10-${10 + i}`, x]) as [string, number][] });
  const cross = (seven: number[]) => findLeads(base(), { hrv7: series(seven), hrv30: series([100, 100, 100]) }).find(l => l.id === 'trend:hrv-cross');
  // Firestore refuses a list directly inside a list, and the whole morning's leads were lost with it.
  const nested = (x: unknown): boolean => Array.isArray(x) ? x.some(y => Array.isArray(y) || nested(y)) : !!x && typeof x === 'object' && Object.values(x).some(nested);
  it('is found in either direction, and only on the day it crosses', () => {
    expect(cross([104, 102, 97])!.summary).toBe('Your 7-day HRV average just crossed below your 30-day average');
    expect(cross([96, 98, 103])!.summary).toBe('Your 7-day HRV average just crossed above your 30-day average');
    expect(cross([104, 102, 101])).toBeUndefined();
  });
  it('keeps each day and its difference by name, in a form that can be saved', () => {
    const lead = cross([104, 102, 97])!;
    expect(lead.facts.gaps).toEqual([{ date: '2026-10-10', weekMinusMonthMs: 4 }, { date: '2026-10-11', weekMinusMonthMs: 2 }, { date: '2026-10-12', weekMinusMonthMs: -3 }]);
    expect(nested(lead)).toBe(false);
  });
});
