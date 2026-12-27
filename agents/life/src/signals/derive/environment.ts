import type { ThresholdRule, ThresholdState } from '../../scripts/types';
import { thresholdName, renderThresholdLabel, renderThresholdLimits, renderFireCondition } from '../../scripts/threshold-render';
import type { SignalOutputs, RuleState } from '../value';

type Reading = { value: number; unit: string; label: string; timestamp: Date; metadata?: Record<string, unknown> };
type ReadingOutput = SignalOutputs['xray'];

export function deriveReading(r: Reading): ReadingOutput {
  return {
    value: Number.isFinite(r.value) ? r.value : null,
    unit: r.unit ?? null,
    label: r.label ?? null,
    readingAt: r.timestamp instanceof Date ? r.timestamp.toISOString() : null,
    ...(r.metadata ? { metadata: r.metadata } : {}),
  };
}

const isoOf = (ts: any): string | null => (ts?.toDate ? ts.toDate().toISOString() : ts instanceof Date ? ts.toISOString() : null);

export function deriveHysteresis(
  rules: ThresholdRule[], state: Record<string, ThresholdState>, result: Record<string, unknown>, evaluatedAt: Date,
  readings?: Record<string, ReadingOutput>,
): SignalOutputs['solar'] {
  const out: RuleState[] = rules.map(r => {
    const s = state[r.id];
    const v = result[r.dataPoint];
    return {
      ruleId: r.id,
      name: thresholdName(r),
      rendered: renderThresholdLabel(r),
      dataPoint: r.dataPoint,
      state: (s?.state ?? 'armed') as RuleState['state'],
      since: isoOf(s?.enteredAt),
      value: typeof v === 'number' ? v : null,
      limits: renderThresholdLimits(r),
      fire: renderFireCondition(r),
    };
  });
  return { rules: out, anyFiring: out.some(r => r.state === 'firing'), evaluatedAt: evaluatedAt.toISOString(), inputs: result, ...(readings ? { readings } : {}) };
}
