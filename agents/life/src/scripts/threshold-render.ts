import { ThresholdRule, ThresholdOp } from './types';

const OP_SYMBOL: Record<ThresholdOp, string> = {
  '<=': '≤', '>=': '≥', '<': '<', '>': '>', '==': '=', '!=': '≠',
};
function op(o: ThresholdOp): string { return OP_SYMBOL[o] ?? o; }

const OP_TOKEN    = /^[≤≥<>=!≠~]+$/;
const NUM_TOKEN   = /^[≤≥<>=!≠~]*[-+−]?\d[\d.,]*[a-z%°/+]*$/i;
const UNIT_TOKEN  = /^(?:nT|km\/s|min(?:ute)?s?|m|h|hrs?|hours?|%|°[FC]?|mm|in|bpm|ms|kg|lbs?|steps?)\.?$/i;
const WINDOW      = /^(?:next|last|past|per|within|every)$/i;
const DANGLING    = /^(?:for|at|over|above|below|under|of|when|than|by|to|from|and|or)$/i;

export function stripThresholdNumbers(text: unknown): string {
  const tokens = String(text ?? '')
    .replace(/\([^)]*\d[^)]*\)/g, ' ')          // a "(…threshold…)" parenthetical
    .split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  let afterNumber = false;
  for (const raw of tokens) {
    const t = raw.replace(/[,;:]+$/, '');
    const windowWord = WINDOW.test(kept[kept.length - 1] ?? '');   // "next 6h", "last 7 days" — a window, not a threshold
    if (!windowWord && (NUM_TOKEN.test(t) || OP_TOKEN.test(t) || (afterNumber && UNIT_TOKEN.test(t)))) { afterNumber = NUM_TOKEN.test(t); continue; }
    afterNumber = false;
    kept.push(raw);
  }
  while (kept.length && (DANGLING.test(kept[kept.length - 1]) || /^[-–—:,;(]+$/.test(kept[kept.length - 1]))) kept.pop();
  return kept.join(' ').replace(/[\s\-–—:,;(]+$/, '').trim();
}

export function thresholdName(rule: Pick<ThresholdRule, 'label' | 'dataPoint'>): string {
  return stripThresholdNumbers(rule.label) || String(rule.dataPoint ?? '');
}

export function renderThresholdLimits(rule: ThresholdRule): string {
  const guard = rule.guardDataPoint ? ` · guard ${rule.guardDataPoint} ${rule.guardWhen ?? '>='} ${rule.guardValue}` : '';
  return `fire ${rule.fireWhen} ${rule.fireValue} · clear ${rule.clearWhen} ${rule.clearValue}${guard} · sustain ${rule.sustainMinutes}m · cooldown ${rule.cooldownMinutes}m`;
}

export function ruleLabelForStorage(input: { name?: unknown; label?: unknown; dataPoint?: unknown }): string {
  return stripThresholdNumbers(input.name ?? input.label) || String(input.dataPoint ?? '');
}

export function normalizeThresholdsForStorage<T extends { label?: unknown; name?: unknown; dataPoint?: unknown }>(rules: T[]): (Omit<T, 'name'> & { label: string })[] {
  return rules.map(r => {
    const { name: _name, ...rest } = r as T & { name?: unknown };
    return { ...rest, label: ruleLabelForStorage(r) } as Omit<T, 'name'> & { label: string };
  });
}

export function renderThresholdLabel(rule: ThresholdRule): string {
  const sustain = rule.sustainMinutes ? `, sustained ${rule.sustainMinutes}m` : '';
  const guard = rule.guardDataPoint
    ? ` AND ${rule.guardDataPoint} ${op(rule.guardWhen ?? '>=')} ${rule.guardValue}`
    : '';
  return `${thresholdName(rule)}: fires when ${rule.dataPoint} ${op(rule.fireWhen)} ${rule.fireValue}${guard}${sustain}`;
}

export function renderThresholds(rules: ThresholdRule[] | undefined): string {
  if (!rules?.length) return '';
  const lines = rules.map(r =>
    `  • ${renderThresholdLabel(r)} (clears ${op(r.clearWhen)} ${r.clearValue}; severity ${r.severity})`,
  );
  return 'OPERATOR-CONFIGURED THRESHOLDS — reason against THESE exact fire values, never a textbook/standard value:\n' + lines.join('\n');
}

export function renderFireCondition(rule: Pick<ThresholdRule, 'fireWhen' | 'fireValue'>): string {
  return `${op(rule.fireWhen)} ${rule.fireValue}`;
}

export const RULE_TOKEN = /\{fire:([a-z0-9-]+)\}/gi;
export function resolveRuleTokens(text: string, rules: Pick<ThresholdRule, 'id' | 'fireWhen' | 'fireValue'>[] | undefined): string {
  return String(text ?? '').replace(RULE_TOKEN, (_m, id: string) => {
    const r = (rules ?? []).find(x => x.id === id);
    return r ? renderFireCondition(r) : `(rule ${id} is not configured)`;
  });
}

export function thresholdsForSubstrate(rules: ThresholdRule[] | undefined): string {
  if (!rules?.length) return '';
  return rules.map(r => `${r.dataPoint}${r.fireWhen}${r.fireValue}${r.guardDataPoint ? `&${r.guardDataPoint}${r.guardWhen ?? '>='}${r.guardValue}` : ''}${r.sustainMinutes ? `@${r.sustainMinutes}m` : ''}`).join('; ');
}

export function scrubStoredRuleText<T extends Record<string, unknown>>(rule: T): Omit<T, 'label'> & { name: string } {
  const { label, ...rest } = rule as T & { label?: unknown; name?: unknown };
  const fallback = String(rest.ruleId ?? rest.dataPoint ?? '');
  return { ...rest, name: stripThresholdNumbers(rest.name ?? label) || fallback } as Omit<T, 'label'> & { name: string };
}
