import { settings } from '../profile/settings';
export const RAW_SOURCES = {
  environmentReadings: 'environment adapters (NOAA Kp/Bz/X-ray, solar wind, OpenWeather, GitHub)',
  adapterState:        'environment adapters — last reading + poll cursor per adapter',
  dailyMetrics:        'Ultrahuman + the Android bridge (steps, HR, HRV, recovery) per day',
  sleepSessions:       'Ultrahuman — sleep per night (the Android bridge\'s Health Connect copies ride along, never the night)',
  hrvReadings:         'Ultrahuman intraday HRV spot readings',
  rawHealthIngests:    'the Android bridge — every raw health payload',
  phoneStepRecords:    'the Android bridge — Health Connect step records by source app (5-min buckets, last ~30h, latest sync wins); the wake rule counts only the phone\'s',
  rawUltrahumanDays:   'Ultrahuman — the full partner-API response per day (every metric, mapped or not)',
  bodyReadings:        'smart scale (weight, body fat)',
  locationHistory:     'the Android bridge — GPS fixes',
  locationLog:         'GPS home departure / arrival records',
  locationHomeState:   'GPS home-presence state',
  locationSignalState: 'location engine working state',
  calendarCache:       'Google Calendar (personal)',
  printJobs:           'Prusa printer via the Android bridge',
  agent_status:        'swarm-exchange status from PM / other agents',
  calendarBookings: settings.archives.calendarBookings,
  githubCommits: settings.archives.githubCommits,
  aiUsageSnapshots:    'Claude Max plan usage (5-hour / weekly limits, extra usage) — posted nightly by a desktop-app scheduled check',
  samsungHealthDays: settings.archives.samsungHealthDays,
  schoolMail:          `Gmail (personal, read only) — messages from the school-mail sender allowlist (PTA, ${settings.schoolLabel}), one doc per Gmail message id`,
  lifeEventsLog: settings.archives.lifeEventsLog,
  householdDayReads: settings.archives.householdDayReads,
} as const;

export type RawCollectionName = keyof typeof RAW_SOURCES;

export const RAW = Object.fromEntries(Object.keys(RAW_SOURCES).map(k => [k, k])) as { readonly [K in RawCollectionName]: K };

export const RAW_SUB = {
  snapshots: 'snapshots',
  _meta:     '_meta',
} as const;
