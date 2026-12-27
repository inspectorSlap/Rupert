export const HEALTH_ALERT_THROTTLE_MS = 60 * 60 * 1000;
export const REQUIRED_CONSECUTIVE_RED = 2;

export interface AlarmState { state?: 'healthy' | 'degraded'; consecutiveRed?: number; lastAlertedAtMs?: number; }
export interface AlarmDecision {
  action:           'none' | 'alert' | 'recovered';
  consecutiveRed:   number;
  state:            'healthy' | 'degraded';
  setAlertedAt:     boolean;
  setDegradedSince: boolean;
}

export function alarmTransition(
  prev: AlarmState,
  isRed: boolean,
  nowMs: number,
  requiredConsecutiveRed: number = REQUIRED_CONSECUTIVE_RED,
  throttleMs: number = HEALTH_ALERT_THROTTLE_MS,
): AlarmDecision {
  const wasDegraded = prev.state === 'degraded';
  if (!isRed) {
    return { action: wasDegraded ? 'recovered' : 'none', consecutiveRed: 0, state: 'healthy', setAlertedAt: false, setDegradedSince: false };
  }
  const consecutiveRed = (prev.consecutiveRed ?? 0) + 1;
  if (consecutiveRed < requiredConsecutiveRed) {
    return { action: 'none', consecutiveRed, state: wasDegraded ? 'degraded' : 'healthy', setAlertedAt: false, setDegradedSince: false };
  }
  const throttled = wasDegraded && (nowMs - (prev.lastAlertedAtMs ?? 0)) < throttleMs;
  return {
    action:           throttled ? 'none' : 'alert',
    consecutiveRed,
    state:            'degraded',
    setAlertedAt:     !throttled,
    setDegradedSince: !wasDegraded,
  };
}
