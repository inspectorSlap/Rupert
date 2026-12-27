import { settings } from '../profile/settings';
import type { RawCollectionName } from './raw-collections';

export type SignalKind = 'passthrough' | 'smoothed' | 'hysteresis' | 'event';
export type SignalKey = 'day' | 'latest';

export interface SignalDef {
  kind: SignalKind;
  key: SignalKey;

  raw: readonly RawCollectionName[];

  fields?: readonly string[];

  script?: string;

  adapters?: readonly string[];

  daily?: true;
  description: string;
}

const define = <T extends Record<string, SignalDef>>(m: T) => m;

export const SIGNALS = define({
  sleep: {
    kind: 'passthrough', key: 'day', raw: ['sleepSessions', 'rawUltrahumanDays'],
    description: 'Last night\'s sleep: score, stages, duration, efficiency, restlessness (toss/turn), temp deviation, HR-drop timing, cycles, wake confirmation.',
  },
  steps: {
    kind: 'passthrough', key: 'day', raw: ['dailyMetrics'],
    fields: ['steps', 'stepsBySource'],
    description: 'Daily steps — freshest device write across the ring (UH) and the phone (bridge).',
  },
  'heart-rate': {
    kind: 'passthrough', key: 'day', raw: ['dailyMetrics'],
    fields: ['restingHeartRate', 'currentHeartRate', 'currentHeartRateAt', 'currentHrBySource'],
    description: 'Resting HR (ring) + current HR (freshest of UH API / Google Health).',
  },
  hrv: {
    kind: 'smoothed', key: 'day', raw: ['dailyMetrics', 'hrvReadings'],
    fields: ['avgSleepHrv', 'hrvAvg'],
    description: 'Nightly sleep HRV vs its own 7-day and 30-day baselines (never an intraday spot).',
  },
  recovery: {
    kind: 'passthrough', key: 'day', raw: ['dailyMetrics'],
    fields: ['recoveryIndex', 'movementIndex', 'vo2Max', 'bodyTempC', 'morningAlertnessStatus',
      'morningAlertnessMin', 'activeMinutes', 'inactiveMinutes', 'metabolicScore', 'activeCalories',
      'movements', 'weeklyActiveMinutes'],
    description: 'UH recovery/movement indices, VO2max, body temp, morning-alertness finality.',
  },
  'samsung-health': {
    kind: 'passthrough', key: 'day', raw: ['samsungHealthDays'],
    description: settings.signals['samsung-health'],
  },
  body: {
    kind: 'passthrough', key: 'day', raw: ['bodyReadings'],
    description: 'Scale: weight, body fat (+ day-over-day deltas).',
  },

  solar: {
    kind: 'hysteresis', key: 'latest', daily: true, raw: ['environmentReadings', 'adapterState'],
    adapters: ['noaa-kp', 'noaa-bz', 'solar-wind'], script: 'solar-storm',
    description: 'Solar Storm rule states (Kp, Bz, wind) through the signal\'s hysteresis.',
  },
  xray: {
    kind: 'passthrough', key: 'latest', raw: ['environmentReadings', 'adapterState'],
    adapters: ['noaa-xray'],
    description: 'GOES X-ray flux (flare class).',
  },
  weather: {
    kind: 'passthrough', key: 'latest', daily: true, raw: ['environmentReadings', 'adapterState'],
    adapters: ['openweather'], script: 'weather-check',
    description: 'Current conditions + forecast (OpenWeather); alerts via the weather-check rules.',
  },
  'work-activity': {
    kind: 'passthrough', key: 'latest', daily: true, raw: ['environmentReadings', 'adapterState', 'githubCommits'],
    adapters: ['github'],
    description: settings.signals['work-activity'],
  },

  wake: {
    kind: 'event', key: 'day', raw: ['sleepSessions', 'dailyMetrics'],
    description: 'Confirmed wake (≥2h sleep + settled ambulation) — the brief\'s trigger event.',
  },
  location: {
    kind: 'event', key: 'latest',
    raw: ['locationHistory', 'locationLog', 'locationHomeState', 'locationSignalState', 'rawHealthIngests'],
    description: 'GPS place/stop/transit state and home departure/arrival events.',
  },
  calendar: {
    kind: 'passthrough', key: 'latest', daily: true, raw: ['calendarCache'],
    description: settings.signals['calendar'],
  },
  printer: {
    kind: 'event', key: 'latest', daily: true, raw: ['printJobs', 'environmentReadings'],
    description: 'Prusa print jobs (pushed by the bridge over local WiFi).',
  },
  'ai-usage': {
    kind: 'passthrough', key: 'latest', daily: true, raw: ['aiUsageSnapshots'],
    description: settings.signals['ai-usage'],
  },
  'life-events': {
    kind: 'event', key: 'latest', daily: true, raw: ['lifeEventsLog'],
    description: settings.signals['life-events'],
  },
  'school-mail': {
    kind: 'event', key: 'latest', raw: ['schoolMail'],
    description: settings.signals['school-mail'],
  },
  household: {
    kind: 'event', key: 'day', raw: ['householdDayReads'],
    description: settings.signals['household'],
  },
  workload: {
    kind: 'passthrough', key: 'latest', daily: true, raw: ['agent_status', 'calendarBookings'],
    description: 'PM busyness: swarm agent status snapshots + PM calendar bookings.',
  },
});

export type SignalId = keyof typeof SIGNALS;

export type DailyId = { [K in SignalId]: (typeof SIGNALS)[K] extends { daily: true } ? K : never }[SignalId];
export const SIGNAL_IDS = Object.keys(SIGNALS) as SignalId[];
export const DAILY_IDS = SIGNAL_IDS.filter(id => (SIGNALS[id] as SignalDef).daily) as DailyId[];

export function signalForAdapter(adapterId: string): SignalId | null {
  for (const id of SIGNAL_IDS) if ((SIGNALS[id] as SignalDef).adapters?.includes(adapterId)) return id;
  return null;
}

export function signalForField(raw: RawCollectionName, field: string): SignalId | null {
  for (const id of SIGNAL_IDS) {
    const d = SIGNALS[id] as SignalDef;
    if (d.raw.includes(raw) && d.fields?.includes(field)) return id;
  }
  return null;
}
