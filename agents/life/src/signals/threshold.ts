import * as logger from 'firebase-functions/logger';
import { admin } from '../firestore/admin';
import {
  ThresholdRule, ThresholdState, ThresholdStateValue, ThresholdFired,
} from '../scripts/types';
import { renderThresholdLabel } from '../scripts/threshold-render';

function evaluate(value: any, op: string, target: number | string | boolean): boolean {
  if (value === null || value === undefined) return false;
  switch (op) {
    case '>':  return value > target;
    case '<':  return value < target;
    case '>=': return value >= target;
    case '<=': return value <= target;
    case '==': return value == target;   // intentional loose equality for bool/num
    case '!=': return value != target;
    default:   return false;
  }
}

export interface ThresholdEngineResult {
  fired:        ThresholdFired[];
  nextState:    Record<string, ThresholdState>;
}

export function runThresholdEngine(
  result:       Record<string, any>,
  rules:        ThresholdRule[],
  currentState: Record<string, ThresholdState>,
  scriptCooldownMinutes?: number,
  eventDriven:  boolean = false,
  now:          Date = new Date(),
): ThresholdEngineResult {
  const fired:     ThresholdFired[]                  = [];
  const nextState: Record<string, ThresholdState>    = { ...currentState };
  const nowTs      = admin.firestore.Timestamp.fromDate(now);
  const nowMs      = now.getTime();

  for (const rule of rules) {
    const prev: ThresholdState = currentState[rule.id] ?? {
      state:     'armed',
      enteredAt: nowTs,
      lastValue: null,
    };

    const value      = result[rule.dataPoint];
    if (!(rule.dataPoint in result)) {
      nextState[rule.id] = prev;   // carry state/cooldownUntil/sustainingSince/lastValue forward
      if (prev.state !== 'armed') {
        logger.info('threshold: dataPoint absent — HOLDING state (no reset)', { ruleId: rule.id, state: prev.state });
      }
      continue;
    }
    const condTrue   = evaluate(value, rule.fireWhen,  rule.fireValue);
    const condClear  = evaluate(value, rule.clearWhen, rule.clearValue);

    const guardOk = !rule.guardDataPoint
      ? true
      : (rule.guardDataPoint in result)
        ? evaluate(result[rule.guardDataPoint], rule.guardWhen ?? '>=', rule.guardValue as any)
        : false;
    const fireEligible = condTrue && guardOk;

    if (eventDriven) {
      if (fireEligible) {
        fired.push({ ruleId: rule.id, label: renderThresholdLabel(rule), severity: rule.severity, dataPoint: rule.dataPoint, value });
        logger.info('threshold: event-tier fired', { ruleId: rule.id, value });
      }
      nextState[rule.id] = { ...prev, state: fireEligible ? 'firing' : 'armed', lastValue: value, ...(fireEligible ? { lastFiredAt: nowTs } : {}) };
      continue;
    }

    const sustainMinNum = Number.isFinite(Number(rule.sustainMinutes)) ? Number(rule.sustainMinutes) : 0;
    const state      = prev.state as ThresholdStateValue;

    let next: ThresholdState = { ...prev, lastValue: value };

    switch (state) {

      case 'armed': {
        if (fireEligible) {
          if (sustainMinNum === 0) {
            fired.push({ ruleId: rule.id, label: renderThresholdLabel(rule), severity: rule.severity, dataPoint: rule.dataPoint, value });
            next = { ...next, state: 'firing', enteredAt: nowTs, lastFiredAt: nowTs };
            logger.info('threshold: fired (no sustain)', { ruleId: rule.id, value });
          } else {
            next = { ...next, state: 'sustaining', enteredAt: nowTs, sustainingSince: nowTs };
            logger.info('threshold: sustain started', { ruleId: rule.id, value, sustainMinutes: rule.sustainMinutes });
          }
        }
        break;
      }

      case 'sustaining': {
        if (!fireEligible) {
          next = { ...next, state: 'armed', enteredAt: nowTs, sustainingSince: undefined };
          logger.info('threshold: sustain cleared before firing', { ruleId: rule.id, value });
        } else {
          const sustainingSinceMs = prev.sustainingSince?.toMillis?.() ?? nowMs;
          const elapsed = nowMs - sustainingSinceMs;
          if (elapsed >= sustainMinNum * 60 * 1000) {
            fired.push({ ruleId: rule.id, label: renderThresholdLabel(rule), severity: rule.severity, dataPoint: rule.dataPoint, value });
            next = { ...next, state: 'firing', enteredAt: nowTs, lastFiredAt: nowTs, sustainingSince: undefined };
            logger.info('threshold: fired after sustain', { ruleId: rule.id, value, elapsedMin: Math.round(elapsed / 60000) });
          }
        }
        break;
      }

      case 'firing': {
        if (condClear) {
          const ruleCdNum   = Number(rule.cooldownMinutes);
          const scriptCdNum = Number(scriptCooldownMinutes);
          const effectiveCooldown = Number.isFinite(ruleCdNum) ? ruleCdNum
                                  : (Number.isFinite(scriptCdNum) ? scriptCdNum : 60);
          const cooldownUntil = admin.firestore.Timestamp.fromDate(
            new Date(nowMs + effectiveCooldown * 60 * 1000)
          );
          next = { ...next, state: 'cooling', enteredAt: nowTs, cooldownUntil };
          logger.info('threshold: condition cleared, cooling', { ruleId: rule.id, cooldownMinutes: effectiveCooldown });
        }
        break;
      }

      case 'cooling': {
        const cooldownUntilMs = prev.cooldownUntil?.toMillis?.() ?? 0;
        if (nowMs >= cooldownUntilMs) {
          next = { ...next, state: 'armed', enteredAt: nowTs, cooldownUntil: undefined };
          logger.info('threshold: cooldown expired, re-arming', { ruleId: rule.id });
        }
        break;
      }
    }

    nextState[rule.id] = next;
  }

  return { fired, nextState };
}
