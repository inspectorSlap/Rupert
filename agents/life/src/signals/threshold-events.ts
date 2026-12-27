import type { ThresholdRule, ThresholdState, ThresholdStateValue } from '../scripts/types';

export interface ThresholdLimits {
  fireWhen: string; fireValue: unknown; clearWhen: string; clearValue: unknown;
  sustainMinutes: unknown; cooldownMinutes: unknown;
}

export interface ThresholdEventRecord {
  at:            string;   // ISO — the evaluation time
  ruleId:        string;
  dataPoint:     string;
  kind:          'transition' | 'break';
  value:         number | string | boolean | null;
  previousValue: number | string | boolean | null;

  from?:         ThresholdStateValue;
  to?:           ThresholdStateValue;

  limit?:        'fire' | 'clear';
  limits:        ThresholdLimits;
}

const holds = (value: unknown, op: string, target: unknown): boolean => {
  if (value === null || value === undefined) return false;
  switch (op) {
    case '>':  return (value as number) >  (target as number);
    case '<':  return (value as number) <  (target as number);
    case '>=': return (value as number) >= (target as number);
    case '<=': return (value as number) <= (target as number);
    case '==': return value == target;
    case '!=': return value != target;
    default:   return false;
  }
};

const limitsOf = (r: ThresholdRule): ThresholdLimits => ({
  fireWhen: r.fireWhen, fireValue: r.fireValue, clearWhen: r.clearWhen, clearValue: r.clearValue,
  sustainMinutes: r.sustainMinutes, cooldownMinutes: r.cooldownMinutes,
});

export function thresholdEvents(
  rules:  ThresholdRule[],
  prev:   Record<string, ThresholdState>,
  next:   Record<string, ThresholdState>,
  result: Record<string, unknown>,
  at:     Date,
): ThresholdEventRecord[] {
  const out: ThresholdEventRecord[] = [];
  const atIso = at.toISOString();
  for (const r of rules) {
    if (!(r.dataPoint in result)) continue;   // absent data drives nothing (signal contract)
    const value = (result[r.dataPoint] ?? null) as ThresholdEventRecord['value'];
    const previousValue = (prev[r.id]?.lastValue ?? null) as ThresholdEventRecord['previousValue'];
    const from = (prev[r.id]?.state ?? 'armed') as ThresholdStateValue;
    const to   = (next[r.id]?.state ?? 'armed') as ThresholdStateValue;
    const base = { at: atIso, ruleId: r.id, dataPoint: r.dataPoint, value, previousValue, limits: limitsOf(r) };
    if (from !== to) out.push({ ...base, kind: 'transition', from, to });
    if (previousValue !== null) {
      for (const [limit, op, target] of [['fire', r.fireWhen, r.fireValue], ['clear', r.clearWhen, r.clearValue]] as const) {
        if (!holds(previousValue, op, target) && holds(value, op, target)) out.push({ ...base, kind: 'break', limit, to });
      }
    }
  }
  return out;
}
