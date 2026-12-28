import { scrubStoredRuleText } from '../scripts/threshold-render';
import type { RuleState, SignalOutputs } from './value';

export function solarRulesForReasoner(rules: RuleState[]) {
  return rules.map(r => ({ rule: r.name, state: r.state, since: r.since, latest: r.value, limits: r.limits }));
}

export function solarBriefLines(rules: RuleState[]): string {
  return rules.map(r => `${r.name}: ${r.state.toUpperCase()}${r.since ? ` since ${r.since}` : ''} (latest ${r.dataPoint} = ${r.value ?? 'n/a'}; ${r.limits})`).join('\n');
}

export function scrubLegacySolarOutput(value: SignalOutputs['solar']): SignalOutputs['solar'] {
  if (!Array.isArray(value?.rules)) return value;
  return {
    ...value,
    rules: value.rules.map(r => {
      const s = scrubStoredRuleText(r as unknown as Record<string, unknown>) as unknown as RuleState;
      return { ...s, rendered: typeof r.rendered === 'string' ? r.rendered : `${s.name}: ${r.limits ?? ''}` };
    }),
  };
}

/** NOAA writes its forecast times in UTC and leaves the zone off. */
export const kpSlotTime = (t: string): string => (/Z$|[+-]\d\d:\d\d$/.test(t) ? t : `${t.trim().replace(' ', 'T')}Z`);

export function kpForecastPeak(slots: readonly { time: string; kp: number }[], issuedAt: string, hours: number): number | null {
  const from = Date.parse(issuedAt), to = from + hours * 3_600_000;
  const utc = (t: string) => Date.parse(kpSlotTime(t));
  const inside = slots.filter(s => Number.isFinite(s.kp) && utc(s.time) + 3 * 3_600_000 > from && utc(s.time) < to).map(s => s.kp);
  return inside.length ? Math.max(...inside) : null;
}
