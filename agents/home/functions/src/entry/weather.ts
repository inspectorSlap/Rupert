import { scheduledJob } from '../platform/jobs';
import { getDb, REGION, SECRETS } from '../platform/runtime';
import { publish } from '../publications/store';
import { configuredWeather, refreshWeather } from '../weather/refresh';

/** Twice inside the topic's TTL (weather/refresh.ts), so one missed run never makes it stale. */
export const weatherRefresh = scheduledJob(
  'weatherRefresh',
  { schedule: 'every 25 minutes', region: REGION, timeoutSeconds: 60, secrets: [SECRETS.openWeatherKey, SECRETS.homeLocation] },
  async () => { await refreshWeather({ ...configuredWeather(process.env), publish: (c) => publish(getDb(), c), now: Date.now }); },
);
