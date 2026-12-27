import * as logger from 'firebase-functions/logger';
import { fmtNowET, fmtDate } from '../utils/date';
import { SignalReader } from '../signals/reader';
import { loadSolarNight, sleepWindow, type SolarNightContext } from '../research/solar-overnight-store';

export interface LifeContext {
  now:              string;
  todayDate:        string;
  sleep:            any | null;

  hrv:              { morningBaseline: number | null; avg: number | null; nightly?: number | null };
  dailyMetrics:     any | null;
  bodyData:         any | null;

  bodyHistory?:     any[];
  environment:      any[];
  activeGoals:      any[];
  pendingOverrides: any[];
  newsAlerts:       any[];
  researchPrograms: any[];
  pendingBriefing:  any[];
  location:         { atHome: boolean; lat: number; lng: number; updatedAt: string } | null;

  solar?:           SolarNightContext['rules'] | null;
  solarWindow?:     SolarNightContext['window'] | null;

  solarDayWindow?:  SolarNightContext['dayWindow'] | null;

  solarForecast?:   { peakKp24h: number; issuedAt: string | null; day: string | null } | null;
}

async function safe<T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err: any) {
    logger.warn(`assembleResearchContext: ${label} failed`, { err: err?.message });
    return fallback;
  }
}

const shiftDate = (date: string, n: number) => new Date(Date.parse(date + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

export async function assembleResearchContext(
  program: { dataSources?: string[] },
  opts: { sessionDate?: string } = {},
): Promise<Partial<LifeContext>> {
  const sources = new Set(program.dataSources ?? []);
  const date = opts.sessionDate;
  const want = (key: string) => sources.has(key);
  const pick = <T>(key: string, fn: () => Promise<T>, fallback: T): Promise<T> =>
    want(key) ? safe(key, fn, fallback) : Promise.resolve(fallback);

  const needDaily = want('daily-metrics') || want('hrv');
  const [sleepV, hrvV, stepsV, hrV, recoveryV, bodyV, bodyHist] = await Promise.all([
    pick('sleep', () => date ? SignalReader.day('sleep', date) : SignalReader.current('sleep'), null),
    needDaily ? safe('hrv', () => date ? SignalReader.day('hrv', date) : SignalReader.current('hrv'), null) : null,
    pick('daily-metrics', () => date ? SignalReader.day('steps', date) : SignalReader.current('steps'), null),
    pick('daily-metrics', () => date ? SignalReader.day('heart-rate', date) : SignalReader.current('heart-rate'), null),
    pick('daily-metrics', () => date ? SignalReader.day('recovery', date) : SignalReader.current('recovery'), null),
    pick('body-data', () => SignalReader.current('body'), null),
    pick('body-data', () => SignalReader.series('body', { from: daysAgo(14), to: daysAgo(-1) }), []),
  ]);

  const sleep = sleepV?.value ?? null;
  const hrv = hrvV?.value ?? null;
  const dailyMetrics = (stepsV || hrV || recoveryV || hrv) ? {
    date:             stepsV?.value.date ?? hrV?.value.date ?? recoveryV?.value.date ?? hrv?.dataDate ?? date ?? null,
    steps:            stepsV?.value.steps ?? null,
    stepsBySource:    stepsV?.value.stepsBySource,
    restingHeartRate: hrV?.value.restingHeartRate ?? null,
    currentHeartRate: hrV?.value.currentHeartRate ?? null,
    avgSleepHrv:      hrv?.nightlyHrvMs ?? null,
    hrvAvg:           hrv?.hrvAvg ?? null,
    ...(recoveryV?.value ?? {}),
  } : null;

  const environment: any[] = [];
  if (want('environment') || want('openweather') || want('noaa-xray')) {
    const [w, x] = await Promise.all([
      safe('weather', () => SignalReader.current('weather'), null),
      safe('xray', () => SignalReader.current('xray'), null),
    ]);
    if (w && (want('environment') || want('openweather'))) environment.push({ adapterId: 'openweather', ...w.value });
    if (x && (want('environment') || want('noaa-xray'))) environment.push({ adapterId: 'noaa-xray', ...x.value });
  }
  if (want('environment') || want('noaa-kp') || want('noaa-bz') || want('solar-wind')) {
    const s = await safe('solar', () => SignalReader.current('solar'), null);
    if (s) environment.push({ adapterId: 'solar-storm-signal', value: s.value.rules.filter(r => r.state === 'firing').length, unit: 'rules firing', label: 'Solar Storm signal (hysteresis states)', metadata: { rules: s.value.rules } });
  }

  const window = want('solar-signal') ? sleepWindow(sleep) : null;
  const nightDate = date ?? (sleepV?.key && /^\d{4}-\d{2}-\d{2}$/.test(sleepV.key) ? sleepV.key : null);
  const dayBefore = window && nightDate ? shiftDate(nightDate, -1) : null;
  const [prevSleepV, solarDaily] = dayBefore ? await Promise.all([
    safe('solar-signal', () => SignalReader.day('sleep', dayBefore), null),
    safe('solar-signal', () => SignalReader.daily('solar', { from: dayBefore, to: dayBefore }), []),
  ]) : [null, []];
  const prevWake = sleepWindow(prevSleepV?.value)?.end ?? null;
  const solarNight = window ? await safe('solar-signal', () => loadSolarNight(window, prevWake), null) : null;
  const dayRollup = solarDaily[0]?.value ?? null;
  const solarForecast = solarNight && dayRollup && dayRollup.kpForecastPeak24h != null
    ? { peakKp24h: dayRollup.kpForecastPeak24h, issuedAt: dayRollup.kpForecastIssuedAt, day: dayBefore }
    : null;

  return {
    now:          fmtNowET(),
    todayDate:    fmtDate(new Date()),
    sleep:        sleep as any,
    hrv:          { morningBaseline: null, avg: hrv?.intradaySpotAvgMs ?? null, nightly: hrv?.nightlyHrvMs ?? null },
    dailyMetrics,
    bodyData:     bodyV?.value ?? null,
    bodyHistory:  (bodyHist as any[]).length ? (bodyHist as any[]).map(v => v.value).reverse() : undefined,
    environment,
    solar:        solarNight?.rules ?? null,
    solarWindow:  solarNight?.window ?? null,
    solarDayWindow: solarNight?.dayWindow ?? null,
    solarForecast,
    activeGoals:      [],
    pendingOverrides: [],
    newsAlerts:       [],
    researchPrograms: [],
    pendingBriefing:  [],
  };
}
