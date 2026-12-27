import { settings } from '../profile/settings';
import { ScriptContext, ScriptDoc } from './types';

function smoothStep(t: number): number {
  return t * t * (3 - 2 * t);
}

function parseTimeToMinutes(isoStr: string): number {
  const timePart = isoStr.includes('T') ? isoStr.split('T')[1] : isoStr;
  const [h, m]   = timePart.slice(0, 5).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getNowMinutesET(now: Date): number {
  const etStr = now.toLocaleString('en-US', { timeZone: settings.static.timezone });
  return new Date(etStr).getHours() * 60 + new Date(etStr).getMinutes();
}

export function getSmartStepTarget(
  nowMinutes:      number,
  wakeMinutes:     number,
  activityEndHour: number,
  dailyGoal:       number,
): number {
  const graceEnd  = wakeMinutes + 180;
  const activeEnd = activityEndHour * 60;

  if (nowMinutes <= graceEnd) {
    const earlyProgress = Math.max(0, (nowMinutes - wakeMinutes) / 180);
    return Math.floor(dailyGoal * 0.02 * earlyProgress);
  }

  if (nowMinutes >= activeEnd) {
    return dailyGoal;
  }

  const t     = (nowMinutes - graceEnd) / (activeEnd - graceEnd);
  const curve = smoothStep(Math.min(1, Math.max(0, t)));
  return Math.floor(dailyGoal * 0.02 + dailyGoal * 0.98 * curve);
}

export interface DailyMetricsResult {
  available:       boolean;
  sessionDate:     string | null;
  steps:           number | null;
  restingHR:       number | null;
  activeCalories:  number | null;
  smartStepTarget: number | null;
  stepsBehindPct:  number | null;
  goalReached:     boolean;
  goalMissedEOD:   boolean;
  dayWrapReached:  boolean;
  stepsGoal:       number | null;
  hrElevated:      boolean;
  hrHigh:          boolean;
  hrLow:           boolean;
  currentHR:       number | null;
  currentHrAgeMin: number | null;
  currentHrFresh:  boolean;
  currentHrHigh:   boolean;
  currentHrLow:    boolean;
  weight_lb:       number | null;
  prevWeight_lb:   number | null;
  delta_lb:        number | null;
  isNewReading:    boolean;
  bodyDate:        string | null;
}

export async function dailyMetricsScript(ctx: ScriptContext): Promise<DailyMetricsResult> {
  const metrics = await ctx.getLatestDailyMetrics();
  const prev    = ctx.getLastResult();

  const bodyReadings  = await ctx.getLatestBodyReadings(2);
  const bLatest       = bodyReadings[0] ?? null;
  const bPrev         = bodyReadings[1] ?? null;
  const weight_lb     = bLatest && typeof bLatest.weight_lb === 'number' ? bLatest.weight_lb : null;
  const prevWeight_lb = bPrev   && typeof bPrev.weight_lb   === 'number' ? bPrev.weight_lb   : null;
  const delta_lb      = weight_lb != null && prevWeight_lb != null
    ? Math.round((weight_lb - prevWeight_lb) * 10) / 10 : null;
  const prevBodyDate  = typeof prev?.bodyDate === 'string' ? prev.bodyDate : null;
  const isNewReading  = bLatest != null && bLatest.date !== prevBodyDate;
  const bodyDate      = (bLatest?.date ?? prevBodyDate) ?? null;

  if (!metrics) {
    return {
      available: false, sessionDate: null, steps: null,
      restingHR: null, activeCalories: null,
      smartStepTarget: null, stepsBehindPct: null,
      goalReached: false, goalMissedEOD: false, dayWrapReached: false, stepsGoal: null,
      hrElevated: false, hrHigh: false, hrLow: false,
      currentHR: null, currentHrAgeMin: null, currentHrFresh: false,
      currentHrHigh: false, currentHrLow: false,
      weight_lb, prevWeight_lb, delta_lb, isNewReading, bodyDate,
    };
  }

  const steps = typeof metrics.steps            === 'number' ? metrics.steps            : null;
  const hr    = typeof metrics.restingHeartRate === 'number' ? metrics.restingHeartRate : null;
  const cals  = typeof metrics.activeCalories   === 'number' ? metrics.activeCalories   : null;

  const prevHr = typeof prev?.restingHR === 'number' ? prev.restingHR : hr;

  const activityEndHour = ctx.config.activityWindowEndHour ?? 21;
  const dailyGoal       = ctx.config.stepsDailyGoal        ?? 6_000;
  const hrElevatedBpm   = ctx.config.hrElevatedBpm         ?? 65;
  const hrHighBpm       = ctx.config.hrHighBpm             ?? 75;
  const hrLowBpm        = ctx.config.hrLowBpm              ?? 45;
  const hrElevatedClear = ctx.config.hrElevatedClearBpm    ?? 60;
  const hrHighClear     = ctx.config.hrHighClearBpm        ?? 70;
  const hrLowClear      = ctx.config.hrLowClearBpm         ?? 50;

  const sleep       = await ctx.getLatestSleepSession();
  const wakeMinutes = sleep?.endTime ? parseTimeToMinutes(sleep.endTime) : 5 * 60;

  const nowMinutes = getNowMinutesET(ctx.now);
  const pastWindow = nowMinutes >= activityEndHour * 60;

  let smartStepTarget: number | null = null;
  let stepsBehindPct:  number | null = null;

  if (steps != null && !pastWindow) {
    smartStepTarget = getSmartStepTarget(nowMinutes, wakeMinutes, activityEndHour, dailyGoal);
    stepsBehindPct = smartStepTarget > 0
      ? Math.max(0, (smartStepTarget - steps) / smartStepTarget)
      : 0;
  }

  const graceEnd  = wakeMinutes + 180;
  const activeEnd = activityEndHour * 60;
  const runFraction = activeEnd > graceEnd
    ? Math.max(0, Math.min(1, (nowMinutes - graceEnd) / (activeEnd - graceEnd)))
    : (nowMinutes >= activeEnd ? 1 : 0);
  const dayWrapReached = steps != null && runFraction >= 0.95;

  const curHr       = typeof metrics.currentHeartRate === 'number' ? metrics.currentHeartRate : null;
  const curHrAtRaw  = metrics.currentHeartRateAt;
  const curHrAtMs   = curHrAtRaw != null ? (Number(curHrAtRaw) > 1e12 ? Number(curHrAtRaw) : Number(curHrAtRaw) * 1000) : null;
  const curHrAgeMin = curHrAtMs != null ? Math.round((ctx.now.getTime() - curHrAtMs) / 60000) : null;

  const curHrFreshWindowMin = ctx.config.currentHrFreshWindowMin ?? 20;
  const curHrHighBpm        = ctx.config.currentHrHighBpm        ?? 135;
  const curHrHighClearBpm   = ctx.config.currentHrHighClearBpm   ?? 127;
  const curHrLowBpm         = ctx.config.currentHrLowBpm         ?? 40;
  const curHrLowClearBpm    = ctx.config.currentHrLowClearBpm    ?? 45;

  const curHrFresh  = curHr != null && curHrAgeMin != null && curHrAgeMin <= curHrFreshWindowMin;
  const prevCurHr   = typeof prev?.currentHR === 'number' ? prev.currentHR : null;

  return {
    available:       true,
    sessionDate:     metrics.sessionDate ?? metrics.date ?? null,
    steps,
    restingHR:       hr,
    activeCalories:  cals,
    smartStepTarget,
    stepsBehindPct,
    goalReached:     steps != null && steps >= dailyGoal,
    goalMissedEOD:   pastWindow && steps != null && steps < dailyGoal,
    dayWrapReached,
    stepsGoal:       dailyGoal,
    hrElevated:      hr != null && hr > hrElevatedBpm && (prevHr == null || prevHr >= hrElevatedClear),
    hrHigh:          hr != null && hr > hrHighBpm    && (prevHr == null || prevHr >= hrHighClear),
    hrLow:           hr != null && hr < hrLowBpm     && (prevHr == null || prevHr < hrLowClear),
    currentHR:       curHr,
    currentHrAgeMin: curHrAgeMin,
    currentHrFresh:  curHrFresh,
    currentHrHigh:   curHrFresh && curHr > curHrHighBpm && (prevCurHr == null || prevCurHr >= curHrHighClearBpm),
    currentHrLow:    curHrFresh && curHr < curHrLowBpm  && (prevCurHr == null || prevCurHr <= curHrLowClearBpm),
    weight_lb, prevWeight_lb, delta_lb, isNewReading, bodyDate,
  };
}

export const DAILY_METRICS_SCRIPT_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:        'Daily Metrics Check',
  description: 'Tracks daily activity (steps, resting HR, active/current HR, active calories) and smart-scale body data (weight + day-over-day swings, merged from the Body Data signal). Smart step pace uses a smoothstep curve scaled to your wake time; flags behind-pace, HR anomalies, and weight spikes/drops.',
  ownerType:   'signal',
  functionName: 'daily-metrics',
  dataInputs:  ['daily', 'body-data'],
  thresholds:      [],
  config: {
    activityWindowEndHour: 21,
    stepsDailyGoal:        6_000,
    hrElevatedBpm:         65,
    hrElevatedClearBpm:    60,
    hrHighBpm:             75,
    hrHighClearBpm:        70,
    hrLowBpm:              45,
    hrLowClearBpm:         50,
    currentHrHighBpm:        135,
    currentHrHighClearBpm:   127,
    currentHrLowBpm:         40,
    currentHrLowClearBpm:    45,
    currentHrFreshWindowMin: 20,
  },
  cooldownMinutes: 60,
  enabled:         true,
  currentState:    {},
};
