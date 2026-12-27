import { settings } from '../profile/settings';
import { SignalReader } from '../signals/reader';
import { MARGINS, nearFiring } from '../scripts/margins';
import { weekdayLabel, type Gathered } from './gather';
import { METRICS as NOTABILITY_METRICS } from '../brain/notability';

export type LeadKind = 'threshold' | 'record' | 'near' | 'geomagnetic' | 'outlook' | 'notable' | 'trend' | 'follow-up'
  | 'plan-usage' | 'workload' | 'edge' | 'agenda' | 'weather' | 'data-gap';
export interface Lead {
  id: string; kind: LeadKind; priority: number;
  metric: string; signal: string;
  investigate: boolean;
  summary: string;
  facts: Record<string, unknown>;
}

const RANK: Record<LeadKind, number> = {
  threshold: 14, record: 13, near: 12, geomagnetic: 11, outlook: 10, notable: 9, trend: 8, 'follow-up': 7,
  'plan-usage': 6, workload: 5, edge: 4, agenda: 3, weather: 2, 'data-gap': 1,
};
const INVESTIGATE: Record<LeadKind, boolean> = {
  threshold: true, record: true, near: true, geomagnetic: true, outlook: true, notable: true, trend: true,
  'follow-up': false, 'plan-usage': false, workload: false, edge: false, agenda: false, weather: false, 'data-gap': false,
};
export const MIN_HISTORY = 14;

export const BOOKKEEPING_RULES = new Set(['new-weight-reading', 'steps-day-report']);

export const STEPS_INSTRUMENT_CHANGE = settings.stepInstrumentChange;
const UH_FROM = settings.nextRingFrom, HRV_AVG_FROM = settings.cleanStart;

export type SeriesMap = Record<string, { label: string; signal: string; unit: string; points: [string, number][] }>;

export async function loadSeries(date: string): Promise<SeriesMap> {
  const w = { from: UH_FROM, to: date };
  const [hrv, hr, sleep, steps, samsung, body, work] = await Promise.all([
    SignalReader.series('hrv', { from: HRV_AVG_FROM, to: date }), SignalReader.series('heart-rate', w), SignalReader.series('sleep', w),
    SignalReader.series('steps', w), SignalReader.series('samsung-health', { from: settings.historyFrom, to: date }),
    SignalReader.series('body', { from: settings.historyFrom, to: date }), SignalReader.daily('work-activity', w),
  ]);
  const m: SeriesMap = {};
  const add = (k: string, label: string, signal: string, unit: string, pts: [string, unknown][]) => {
    m[k] = { label, signal, unit, points: pts.filter((p): p is [string, number] => typeof p[1] === 'number' && Number.isFinite(p[1])).sort((a, b) => a[0].localeCompare(b[0])) };
  };
  add('hrv7', 'HRV 7-day average', 'hrv', 'ms', hrv.map(v => [v.key, v.value.sevenDayBaselineMs]));
  add('hrv30', 'HRV 30-day average', 'hrv', 'ms', hrv.map(v => [v.key, v.value.thirtyDayBaselineMs]));
  add('rhr', 'resting HR', 'heart-rate', 'bpm', hr.map(v => [v.key, v.value.restingHeartRate]));
  add('sleepScore', 'sleep score', 'sleep', '', sleep.map(v => [v.key, (v.value as any).sleepScore]));
  add('sleepMin', 'total sleep', 'sleep', 'min', sleep.map(v => [v.key, (v.value as any).totalDurationMinutes]));
  add('deep', 'deep sleep', 'sleep', 'min', sleep.map(v => [v.key, (v.value as any).deepMinutes]));
  add('rem', 'REM', 'sleep', 'min', sleep.map(v => [v.key, (v.value as any).remMinutes]));
  const uhSteps = new Map(steps.map(v => [v.key, v.value.steps] as [string, number | null]));
  const samsungSteps = samsung.filter(v => !uhSteps.has(v.key)).map(v => [v.key, v.value.steps] as [string, unknown]);
  add('steps', "yesterday's steps", 'steps', 'steps', [...samsungSteps, ...steps.map(v => [v.key, v.value.steps] as [string, unknown])]);
  add('weight', 'weight', 'body', 'lb', body.map(v => [v.key, v.value.weight_lb]));
  add('commits', "yesterday's commits", 'work-activity', 'commits', work.map(v => [v.key, v.value.commits]));
  return m;
}

export function metricKey(metric: string): string {
  const k = metric.toLowerCase().replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  return METRIC_ALIASES.has(k) ? METRIC_ALIASES.get(k)! : k;
}
const METRIC_ALIASES = new Map<string, string>([['rhr', 'resting hr'], ['resting heart rate', 'resting hr'], ['restinghr', 'resting hr']]);

const HRV_SERIES = new Set(['hrv7', 'hrv30']);
const TREND_SERIES = new Set(['hrv7', 'hrv30', 'weight', 'rhr']);

export const THEMES = ['sleep', 'recovery', 'body', 'physical-exertion', 'busyness-work', 'environment', 'other'] as const;
export type Theme = typeof THEMES[number];
const THEME_OF_SIGNAL = new Map<string, Theme>([
  ['sleep', 'sleep'],
  ['hrv', 'recovery'], ['heart-rate', 'recovery'],
  ['body', 'body'],
  ['steps', 'physical-exertion'],
  ['work-activity', 'busyness-work'], ['ai-usage', 'busyness-work'], ['workload', 'busyness-work'],
  ['weather', 'environment'], ['solar', 'environment'],
]);

export function themeOf(lead: Lead): Theme {
  return THEME_OF_SIGNAL.get(lead.signal) ?? 'other';
}

export function groupLeadsByTheme(leads: Lead[]): { theme: Theme; leads: Lead[]; strength: number }[] {
  const groups = new Map<Theme, { theme: Theme; leads: Lead[]; strength: number }>();
  for (const l of [...leads].sort((a, b) => b.priority - a.priority)) {
    const theme = themeOf(l);
    const g = groups.get(theme) ?? { theme, leads: [], strength: l.priority };
    g.leads.push(l);
    g.strength = Math.max(g.strength, l.priority);
    groups.set(theme, g);
  }
  return [...groups.values()].sort((a, b) => b.strength - a.strength);
}

const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fmt = (x: number) => (Math.abs(x) >= 1000 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('en-US');
const etHour = (iso: string): number => Number(new Date(iso).toLocaleString('en-US', { timeZone: settings.static.timezone, hour: 'numeric', hour12: false })) % 24;

function hrvRead(g: Gathered): Record<string, unknown> | null {
  return g.hrv ? { lastNights: g.hrv.lastNights, sevenDayAvgMs: g.hrv.sevenDayAvgMs, thirtyDayAvgMs: g.hrv.thirtyDayAvgMs, weekVsMonthPct: g.hrv.weekVsMonthPct } : null;
}

export function dataGaps(g: Gathered): string[] {
  const gaps: string[] = [];
  if (g.sleep == null) gaps.push('no sleep record for last night');
  else if (!g.sleep.hasStages) gaps.push('no sleep stages for last night');
  const night = g.hrv?.lastNights[0];
  if (!night || night.date !== g.date || night.ms == null) gaps.push('no nightly HRV for last night');
  const sq = g.scripts.find(s => s.script === 'sleep-quality')?.values;
  if (sq && sq.completenessOk === false) gaps.push('the sleep script marks last night incomplete');
  if (g.recovery && g.recovery.morningAlertnessStatus && g.recovery.morningAlertnessStatus !== 'calculated') gaps.push(`the ring's night is still provisional (${g.recovery.morningAlertnessStatus})`);
  for (const f of g.feeds) if (f.status === 'error' || f.status === 'empty') gaps.push(`${f.adapterId} feed: last poll ${f.status === 'error' ? `failed (${f.error ?? 'no reason'})` : 'came back empty'}`);
  for (const s of g.scripts) if (s.health && !s.health.ok) gaps.push(`${s.signal}: its script failed (${s.health.lastError ?? 'no reason'})`);
  for (const e of g.errors) gaps.push(`couldn't read ${e.input} (${e.error})`);
  return gaps;
}

export function findLeads(g: Gathered, m: SeriesMap, opts: { rulesCurrent?: boolean } = {}): Lead[] {
  const leads: Lead[] = [];
  const push = (l: Omit<Lead, 'priority' | 'investigate'>) => leads.push({ ...l, priority: RANK[l.kind], investigate: INVESTIGATE[l.kind] });
  const rulesCurrent = opts.rulesCurrent ?? true;

  if (rulesCurrent) for (const s of g.scripts) {
    if (s.script === 'solar-storm') continue;
    for (const r of s.rules) {
      if (BOOKKEEPING_RULES.has(r.id)) continue;
      if (r.state === 'firing' || r.state === 'sustaining') {
        push({ id: `threshold:${r.id}`, kind: 'threshold', metric: r.id, signal: s.signal,
          summary: `${s.signal}: rule "${r.id}" is ${r.state.toUpperCase()} (fires when ${r.dataPoint} ${r.fireWhen} ${r.fireValue})`,
          facts: { rule: r.id, state: r.state, since: r.since, tier: r.tier, values: s.values, ...(s.script === 'hrv-analysis' ? { hrv: hrvRead(g) } : {}) } });
        continue;
      }
      const v = s.values[r.dataPoint], fire = Number(r.fireValue), clear = Number(r.clearValue);
      const dir = r.fireWhen === '<' || r.fireWhen === '<=' ? 'below' : r.fireWhen === '>' || r.fireWhen === '>=' ? 'above' : null;
      if (r.state === 'armed' && dir && typeof v === 'number' && Number.isFinite(fire) && nearFiring(v, fire, dir, clear)) {
        push({ id: `near:${r.id}`, kind: 'near', metric: r.id, signal: s.signal,
          summary: `${s.signal}: ${r.dataPoint} = ${fmt(v)} is inside your "${r.id}" band — past the clear line (${r.clearWhen} ${r.clearValue}), not yet firing (${r.fireWhen} ${r.fireValue})`,
          facts: { rule: r.id, value: v, fire, clear } });
      }
    }
    for (const mg of MARGINS.filter(x => x.script === s.script)) {
      const v = s.values[mg.value], fire = Number(s.config[mg.fireKey]), clear = mg.clearKey != null ? Number(s.config[mg.clearKey]) : null;
      if (typeof v !== 'number' || !Number.isFinite(fire)) continue;
      if (nearFiring(v, fire, mg.dir, clear, mg.bandPct)) push({ id: `near:${mg.script}:${mg.value}:${mg.fireKey}`, kind: 'near', metric: mg.label, signal: s.signal,
        summary: `${mg.label} ${fmt(v)} is close to your limit (${mg.dir === 'below' ? 'fires below' : 'fires above'} ${fire}${clear != null ? `, clears at ${clear}` : ''})`,
        facts: { value: v, fire, clear, ...(mg.script === 'hrv-analysis' ? { hrv: hrvRead(g) } : {}) } });
    }
  }

  for (const [k, s] of Object.entries(m)) {
    const day = k === 'steps' || k === 'commits' ? addDays(g.date, -1) : k === 'weight' ? g.body?.date : g.date;
    if (!day) continue;
    const when = k === 'weight' ? ` (${weekdayLabel(day)})` : '';
    const today = s.points.find(p => p[0] === day)?.[1];
    const past = s.points.filter(p => p[0] < day);
    if (today != null && past.length >= MIN_HISTORY) {
      const lo = past.reduce((a, b) => (b[1] < a[1] ? b : a)), hi = past.reduce((a, b) => (b[1] > a[1] ? b : a));
      if (today < lo[1] || today > hi[1]) {
        const dir = today < lo[1] ? 'low' : 'high', prev = dir === 'low' ? lo : hi;
        const crosses = k === 'steps' && prev[0] < STEPS_INSTRUMENT_CHANGE && day >= STEPS_INSTRUMENT_CHANGE;
        push({ id: `record:${k}`, kind: 'record', metric: s.label, signal: s.signal,
          summary: `${s.label}${when} ${fmt(today)}${s.unit ? ' ' + s.unit : ''} is a new ${dir} across ${past.length} days (previous ${dir} ${fmt(prev[1])} on ${prev[0]})` +
            (crosses ? ' — NOTE: compares across the Sept 2026 step-instrument change (not yet calibrated)' : ''),
          facts: { value: today, previous: prev[1], previousDate: prev[0], days: past.length, since: s.points[0][0], ...(crosses ? { crossesInstrumentChange: true } : {}),
            ...(k === 'weight' ? { date: day, dateLabel: weekdayLabel(day) } : {}), ...(HRV_SERIES.has(k) ? { hrv: hrvRead(g) } : {}) } });
      }
    }
    if (TREND_SERIES.has(k)) {
      const last = s.points.filter(p => p[0] <= day).slice(-5).map(p => p[1]);
      if (last.length === 5) {
        const ups = last.slice(1).every((v, i) => v > last[i]), downs = last.slice(1).every((v, i) => v < last[i]);
        if (ups || downs) push({ id: `trend:${k}`, kind: 'trend', metric: s.label, signal: s.signal,
          summary: `${s.label}${when} has ${ups ? 'risen' : 'fallen'} 4 readings in a row: ${last.map(fmt).join(' → ')}${s.unit ? ' ' + s.unit : ''}`,
          facts: { values: last, ...(k === 'weight' ? { date: day, dateLabel: weekdayLabel(day) } : {}), ...(HRV_SERIES.has(k) ? { hrv: hrvRead(g) } : {}) } });
      }
    }
  }
  const h7 = m.hrv7?.points ?? [], h30 = new Map(m.hrv30?.points ?? []);
  // Named fields, not pairs: the morning's record is a Firestore document, and Firestore refuses a list inside a list.
  const gaps = h7.filter(p => h30.has(p[0])).map(p => ({ date: p[0], weekMinusMonthMs: p[1] - (h30.get(p[0]) as number) })).slice(-3);
  const first = gaps[0], latest = gaps[gaps.length - 1];
  if (gaps.length >= 2 && latest.date === g.date && Math.sign(first.weekMinusMonthMs) !== Math.sign(latest.weekMinusMonthMs) && latest.weekMinusMonthMs !== 0) {
    push({ id: 'trend:hrv-cross', kind: 'trend', metric: 'HRV 7-day vs 30-day', signal: 'hrv',
      summary: `Your 7-day HRV average just crossed ${latest.weekMinusMonthMs < 0 ? 'below' : 'above'} your 30-day average`, facts: { gaps, hrv: hrvRead(g) } });
  }

  const signalOf = (metric: string) => NOTABILITY_METRICS.find(d => d.metric === metric)?.signal ?? metric;
  for (const f of g.notability) {
    if (f.value == null) continue;
    const isHrv = /hrv/i.test(f.metric) || /hrv/i.test(f.label);
    const extra = isHrv ? { hrv: hrvRead(g) } : {};
    if (f.notable) push({ id: `notable:${f.metric}`, kind: 'notable', metric: f.label, signal: signalOf(f.metric),
      summary: `${f.label} ${f.value}${f.unit ? ' ' + f.unit : ''} is ${f.level} for you (p${f.percentile}, your median ${f.baseline?.median})`, facts: { ...f, ...extra } });
    else if (/end of range/.test(f.level)) push({ id: `edge:${f.metric}`, kind: 'edge', metric: f.label, signal: signalOf(f.metric),
      summary: `${f.label} ${f.value}${f.unit ? ' ' + f.unit : ''} is at the ${f.level} for you (p${f.percentile})`, facts: { ...f, ...extra } });
  }

  const health = new Map<string, Lead>();
  for (const l of leads) { const k = metricKey(l.metric); const cur = health.get(k); if (!cur || l.priority > cur.priority) health.set(k, l); }
  const out = [...health.values()];
  const add = (l: Omit<Lead, 'priority' | 'investigate'>) => out.push({ ...l, priority: RANK[l.kind], investigate: INVESTIGATE[l.kind] });

  const agenda = [...(g.calendar?.today ?? []).map(e => ({ ...e, day: 'today' })),
    ...(g.calendar?.tomorrow ?? []).filter(e => e.allDay || (e.start != null && etHour(e.start) < 12)).map(e => ({ ...e, day: 'tomorrow' }))];
  agenda.forEach((e, i) => add({ id: `agenda:${e.day}:${i}`, kind: 'agenda', metric: `agenda ${e.day} ${i}`, signal: 'calendar',
    summary: `${e.day === 'today' ? 'Today' : 'Tomorrow'} ${e.when}: ${e.title}`, facts: { ...e } }));

  const w = g.weather;
  if (w) {
    add({ id: 'weather:today', kind: 'weather', metric: 'weather', signal: 'weather',
      summary: `Now ${w.now?.tempF ?? '?'}°F ${w.now?.conditions ?? ''}; today ${w.today?.lowF ?? '?'}–${w.today?.highF ?? '?'}°F` +
        (w.rain.intensityTier ? `; rain tier ${w.rain.intensityTier}` : '') + (w.floodAlertTier ? `; flood alert tier ${w.floodAlertTier}` : ''),
      facts: { ...w } });
    const alerting = w.floodAlertTier > 0 || w.alerts.length > 0 || !!w.ruleAlert.summary;
    for (const e of agenda.filter(x => x.day === 'today' && x.start)) {
      const t = Date.parse(e.start!);
      const slot = w.hourly.find(x => x.at != null && t >= Date.parse(x.at) && t < Date.parse(x.at) + 3 * 3600_000);
      const wet = slot && slot.chanceOfRainPct >= 50 && (slot.rainMm ?? 0) > 0;
      if (wet || alerting) add({ id: `outlook:${e.title}`, kind: 'outlook', metric: `outlook ${e.title}`, signal: 'weather',
        summary: `${e.when} ${e.title}: ${wet ? `rain likely then (${slot!.chanceOfRainPct}%, ${slot!.rainMm} mm)` : ''}${wet && alerting ? '; ' : ''}${alerting ? `alert in effect (${w.ruleAlert.flood ?? w.ruleAlert.summary ?? w.alerts.map(a => a.event).join(', ')})` : ''}`,
        facts: { event: e, slot: slot ?? null, floodAlertTier: w.floodAlertTier, alerts: w.alerts, ruleAlert: w.ruleAlert } });
    }
  }

  for (const win of g.claudePlan?.windows ?? []) {
    if (win.projectedAtReset != null && win.projectedAtReset >= 90) add({ id: `plan-usage:${win.label}`, kind: 'plan-usage', metric: `plan ${win.label}`, signal: 'ai-usage',
      summary: `Claude ${win.label}: ${win.percentUsed}% used, on pace for ~${win.projectedAtReset}% before it resets`, facts: { ...win } });
  }
  const extra = /([\d.]+) of ([\d.]+)/.exec(g.claudePlan?.extraUsage ?? '');
  if (extra && Number(extra[2]) > 0 && Number(extra[1]) / Number(extra[2]) >= 0.8) add({ id: 'plan-usage:extra', kind: 'plan-usage', metric: 'plan extra', signal: 'ai-usage',
    summary: `Claude extra usage near its cap: ${g.claudePlan!.extraUsage}`, facts: { extraUsage: g.claudePlan!.extraUsage } });

  const wl = g.workload;
  if (wl && ((wl.pendingItems ?? 0) > 0 || (wl.escalations ?? 0) > 0)) add({ id: 'workload:pm', kind: 'workload', metric: 'workload', signal: 'workload',
    summary: `PM agent: ${wl.pendingItems ?? 0} pending item(s), ${wl.escalations ?? 0} escalation(s)`, facts: { ...wl } });

  if (g.solar && (g.solar.firing.length || g.solar.firedLast12h.length)) add({ id: 'geomagnetic', kind: 'geomagnetic', metric: 'geomagnetic', signal: 'solar',
    summary: g.solar.firing.length ? `Solar Storm: ${g.solar.firing.map(r => r.rule).join(', ')} firing` : `Solar Storm: ${[...new Set(g.solar.firedLast12h.map(r => r.rule))].join(', ')} fired in the last 12 h`,
    facts: { ...g.solar } });

  const gapList = dataGaps(g);
  if (gapList.length) add({ id: 'data-gap', kind: 'data-gap', metric: 'data-gap', signal: 'feeds',
    summary: `Partial read — ${gapList.join('; ')}`, facts: { gaps: gapList } });

  return out.sort((a, b) => b.priority - a.priority);
}
