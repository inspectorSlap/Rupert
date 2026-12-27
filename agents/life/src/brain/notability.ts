import { settings } from '../profile/settings';
import { SignalReader } from '../signals/reader';

export const CLEAN_DATA_START = settings.cleanStart;
export const BASELINE_MAX_DAYS = 90;

export const MIN_BASELINE_N = 10;

export type Level = 'exceptionally low' | 'unusually low' | 'low end of range' | 'normal' | 'high end of range' | 'unusually high' | 'exceptionally high' | 'insufficient baseline' | 'no data';

export interface Baseline { n: number; median: number; mad: number; from: string; to: string }
export interface MetricFlag {
  metric: string;
  label: string;
  unit: string;
  value: number | null;
  date: string;
  baseline: Baseline | null;
  z: number | null;
  percentile: number | null;
  level: Level;
  notable: boolean;

  known: boolean;
}

export function judge(value: number | null, history: number[]): Pick<MetricFlag, 'z' | 'percentile' | 'level' | 'notable'> & { stats: { n: number; median: number; mad: number } | null } {
  const xs = history.filter(Number.isFinite).sort((a, b) => a - b);
  if (value == null || !Number.isFinite(value)) return { z: null, percentile: null, level: 'no data', notable: false, stats: null };
  if (xs.length < MIN_BASELINE_N) return { z: null, percentile: null, level: 'insufficient baseline', notable: false, stats: null };
  const med = median(xs);
  const mad = median(xs.map(x => Math.abs(x - med)).sort((a, b) => a - b));
  const below = xs.filter(x => x < value).length, ties = xs.filter(x => x === value).length;
  const percentile = Math.round(((below + ties / 2) / xs.length) * 100);
  const z = mad > 0 ? (value - med) / (1.4826 * mad) : null;
  const level: Level = z != null
    ? (z <= -3 ? 'exceptionally low' : z <= -2 ? 'unusually low' : z >= 3 ? 'exceptionally high' : z >= 2 ? 'unusually high' : 'normal')
    : (percentile <= 2 ? 'exceptionally low' : percentile <= 5 ? 'unusually low' : percentile >= 98 ? 'exceptionally high' : percentile >= 95 ? 'unusually high' : 'normal');
  const notable = level !== 'normal';
  const banded: Level = !notable && percentile <= 10 ? 'low end of range' : !notable && percentile >= 90 ? 'high end of range' : level;
  return { z: z != null ? Math.round(z * 10) / 10 : null, percentile, level: banded, notable, stats: { n: xs.length, median: med, mad } };
}

function median(sorted: number[]): number {
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};

export function baselineWindow(date: string): { from: string; to: string } {
  const rolling = addDays(date, -BASELINE_MAX_DAYS);
  return { from: rolling > CLEAN_DATA_START ? rolling : CLEAN_DATA_START, to: addDays(date, -1) };
}

type DaySignal = 'sleep' | 'hrv' | 'heart-rate' | 'steps' | 'body';
interface MetricDef { metric: string; label: string; unit: string; signal: DaySignal; pick: (v: any) => number | null; known?: string; dayOffset?: number; lookbackDays?: number }

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export const METRICS: MetricDef[] = [
  { metric: 'hrv',        label: 'nightly HRV',        unit: 'ms',    signal: 'hrv',        pick: v => num(v.nightlyHrvMs),         known: 'HRV' },
  { metric: 'rhr',        label: 'resting HR',         unit: 'bpm',   signal: 'heart-rate', pick: v => num(v.restingHeartRate),     known: 'heart rate' },
  { metric: 'sleepScore', label: 'sleep score',        unit: '',      signal: 'sleep',      pick: v => num(v.sleepScore),           known: 'sleep score' },
  { metric: 'sleepMin',   label: 'total sleep',        unit: 'min',   signal: 'sleep',      pick: v => num(v.totalDurationMinutes), known: 'total sleep' },
  { metric: 'deepMin',    label: 'deep sleep',         unit: 'min',   signal: 'sleep',      pick: v => num(v.deepMinutes),          known: 'deep sleep' },
  { metric: 'remMin',     label: 'REM',                unit: 'min',   signal: 'sleep',      pick: v => num(v.remMinutes),           known: 'REM' },
  { metric: 'efficiency', label: 'sleep efficiency',   unit: '%',     signal: 'sleep',      pick: v => num(v.efficiencyPct) },
  { metric: 'restless',   label: 'restlessness (toss & turns)', unit: '', signal: 'sleep',  pick: v => num(v.tossTurns) },
  { metric: 'stepsYday',  label: "yesterday's steps",  unit: 'steps', signal: 'steps',      pick: v => num(v.steps), dayOffset: -1 },
  { metric: 'weightDelta', label: 'scale change vs previous weigh-in', unit: 'lb', signal: 'body', pick: v => num(v.deltaLb), lookbackDays: 1 },
];

export const SCALE_JUMP_LB = 1;

export async function computeNotability(date: string, knownBeforeBrief: string[]): Promise<MetricFlag[]> {
  const knownSet = new Set(knownBeforeBrief.map(k => k.toLowerCase()));
  const from = baselineWindow(addDays(date, -1)).from;
  const bySignal = new Map<DaySignal, Promise<{ key: string; value: any }[]>>();
  const load = (signal: DaySignal) => {
    if (!bySignal.has(signal)) {
      bySignal.set(signal, SignalReader.series(signal, { from, to: date })
        .then(vs => vs.map(v => ({ key: v.key, value: v.value as any }))).catch(() => []));
    }
    return bySignal.get(signal)!;
  };

  return Promise.all(METRICS.map(async m => {
    const rows = await load(m.signal);
    let day = addDays(date, m.dayOffset ?? 0);
    if (m.lookbackDays) {
      const earliest = addDays(day, -m.lookbackDays);
      const newest = rows.filter(r => r.key >= earliest && r.key <= day).sort((a, b) => b.key.localeCompare(a.key))[0];
      if (newest) day = newest.key;
    }
    const w = baselineWindow(day);
    const history = rows.filter(r => r.key >= w.from && r.key <= w.to).map(r => m.pick(r.value)).filter((x): x is number => x != null);
    const today = rows.find(r => r.key === day);
    const value = today ? m.pick(today.value) : null;
    const v = judge(value, history);
    let { level, notable } = v;
    if (m.metric === 'weightDelta' && value != null && value >= SCALE_JUMP_LB) { notable = true; if (level === 'normal' || level === 'insufficient baseline') level = 'unusually high'; }
    return {
      metric: m.metric, label: m.label, unit: m.unit, value, date: day,
      baseline: v.stats ? { ...v.stats, median: Math.round(v.stats.median * 10) / 10, mad: Math.round(v.stats.mad * 10) / 10, ...w } : null,
      z: v.z, percentile: v.percentile, level, notable,
      known: !!m.known && knownSet.has(m.known.toLowerCase()),
    };
  }));
}

export function formatNotabilityForComposer(flags: MetricFlag[]): string {
  const notable = flags.filter(f => f.notable);
  const seenNormal = flags.filter(f => !f.notable && f.known && f.value != null).map(f => f.label);
  const context = flags.filter(f => !f.notable && !f.known && f.value != null);
  const v = (f: MetricFlag) => `${f.value}${f.unit ? ' ' + f.unit : ''}`;
  return `[NOTABILITY — computed in code against ${settings.operatorName}'s personal baselines; final, do not recompute]
NOTABLE (news — say why it matters today):
${notable.length ? notable.map(f => `- ${f.label} (${f.date}): ${v(f)} → ${f.level.toUpperCase()} for ${settings.objectPronoun}${f.percentile != null ? `, p${f.percentile}` : ''}`).join('\n') : '- none'}
Already seen in the Ultrahuman app and NORMAL for ${settings.objectPronoun} (not news — do not mention): ${seenNormal.length ? seenNormal.join(', ') : 'none'}
Other context (normal for ${settings.objectPronoun} — not news on its own): ${context.length ? context.map(f => `${f.label} ${v(f)}${f.level.endsWith('range') ? ` (${f.level})` : ''}`).join('; ') : 'none'}`;
}

export function formatNotability(flags: MetricFlag[]): string {
  const line = (f: MetricFlag) => {
    const v = f.value == null ? 'no data' : `${f.value}${f.unit ? ' ' + f.unit : ''}`;
    const base = f.baseline ? ` — your median ${f.baseline.median}${f.unit ? ' ' + f.unit : ''} over ${f.baseline.n} days` : '';
    const pct = f.percentile != null ? `, p${f.percentile}` : '';
    const tag = f.level === 'normal' ? 'normal for you' : f.level.endsWith('range') ? `${f.level} (normal for you — not news)` : f.level;
    return `- ${f.label} (${f.date}): ${v} → ${f.notable ? `${f.level.toUpperCase()} for you` : tag}${pct}${base}${f.known ? ` · ${settings.operatorName} has ALREADY SEEN this` : ''}${f.notable ? ' · NOTABLE' : ''}`;
  };
  return `[NOTABILITY — computed in code against ${settings.operatorName}'s personal baselines (clean data from ${CLEAN_DATA_START}, ≤${BASELINE_MAX_DAYS} days). These verdicts are final: do not recompute or second-guess them.]
${flags.map(line).join('\n')}`;
}
