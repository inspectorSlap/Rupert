import { ScriptContext, ScriptDoc } from './types';

export const dataMonitorScript = async (ctx: ScriptContext): Promise<Record<string, any>> => {
  const result: Record<string, any> = {};

  const adapterIds = ['noaa-kp', 'noaa-bz', 'solar-wind', 'noaa-xray', 'openweather'];
  await Promise.all(
    adapterIds.map(async (id) => {
      try {
        const reading = await ctx.getLatestReading(id);
        if (reading != null && typeof reading.value === 'number') {
          result[id] = reading.value;
        }
      } catch { /* adapter unavailable — skip */ }
    })
  );

  try {
    const daily = await ctx.getLatestDailyMetrics();
    if (daily) {
      if (typeof daily.steps              === 'number') result['steps']          = daily.steps;
      if (typeof daily.restingHeartRate   === 'number') result['restingHR']      = daily.restingHeartRate;
      if (typeof daily.activeCalories     === 'number') result['activeCalories'] = daily.activeCalories;
    }
  } catch { /* unavailable — skip */ }

  try {
    const sleep = await ctx.getLatestSleepSession();
    if (sleep) {
      if (typeof sleep.sleepScore      === 'number') result['sleepScore']       = sleep.sleepScore;
      if (typeof sleep.durationMinutes === 'number') result['sleepDurationMin'] = sleep.durationMinutes;
    }
  } catch { /* unavailable — skip */ }

  try {
    const body = await ctx.getLatestBodyReadings(1);
    if (body[0]) {
      if (typeof body[0].weight_lb  === 'number') result['weight_lb'] = body[0].weight_lb;
      if (typeof body[0].body_fat   === 'number') result['bodyFat']   = body[0].body_fat;
    }
  } catch { /* unavailable — skip */ }

  try {
    const hrvData = await ctx.getRecentHrvAverages(1);
    if (hrvData[0]) {
      result['hrv_avg'] = hrvData[0].avgRmssd;
    }
  } catch { /* unavailable — skip */ }

  return result;
};

export const DATA_MONITOR_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:         'Custom Data Monitor',
  description:  'Generic monitor for Rupert-created signals. Fetches raw numeric values from adapters and health data.',
  ownerType:    'signal',
  functionName: 'data-monitor',
  dataInputs:   [],
  thresholds:   [],
  config:       {},
  cooldownMinutes: 60,
  enabled:      true,
  currentState: {},
};
