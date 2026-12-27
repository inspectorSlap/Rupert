// Fetch the weather and publish it. A source that fails twice is published as `unavailable`, so the house marks what it
// has as old instead of showing it as current.
import { logger } from 'firebase-functions/v2';
import { utcSeconds, type TopicContent, type TopicEnvelope } from '../contracts/home-data-v1';
import { HomeLocationSchema, type HomeLocation } from './location';
import { openWeather } from './openweather';
import { projectWeather } from './project';
import { SourceError, type Forecast, type WeatherSource } from './source';

/** The contract's suggested TTL: two refreshes (entry/weather.ts) fit inside it. */
export const WEATHER_TTL_S = 3600;

export interface WeatherDeps {
  home: HomeLocation;
  source: WeatherSource;
  publish: (content: TopicContent) => Promise<TopicEnvelope | null>;
  now: () => number;
  retryDelayMs?: number;
}

async function fetchTwice(source: WeatherSource, delayMs: number): Promise<Forecast> {
  try { return await source(); } catch (err) {
    if (err instanceof SourceError && err.reason === 'not-configured') throw err;
    await new Promise((r) => setTimeout(r, delayMs));
    return source();
  }
}

const unavailable = (err: unknown, nowMs: number): TopicContent => ({
  topic: 'weather', fetchedAt: utcSeconds(nowMs), ttlSeconds: WEATHER_TTL_S, status: 'unavailable',
  reason: err instanceof SourceError ? err.reason : 'source-error', data: null,
});

export async function refreshWeather(d: WeatherDeps): Promise<TopicEnvelope | null> {
  let forecast: Forecast;
  try {
    forecast = await fetchTwice(d.source, d.retryDelayMs ?? 3_000);
  } catch (err) {
    logger.warn('weather: the source failed', { err: err instanceof SourceError ? err.message : 'unexpected error' });
    return d.publish(unavailable(err, d.now()));
  }
  const nowMs = d.now();
  return d.publish({ topic: 'weather', fetchedAt: utcSeconds(nowMs), ttlSeconds: WEATHER_TTL_S, status: 'ok', data: projectWeather(forecast, d.home, nowMs) });
}

/** The live source and location, from this function's bound secrets. Missing or malformed ones are `not-configured`. */
export function configuredWeather(env: NodeJS.ProcessEnv): Pick<WeatherDeps, 'home' | 'source'> {
  const fail = (what: string): Pick<WeatherDeps, 'home' | 'source'> => ({
    home: { lat: 0, lon: 0, timeZone: 'UTC', label: 'Home' },
    source: () => Promise.reject(new SourceError('not-configured', `${what} is missing or malformed`)),
  });
  const key = env.OPENWEATHER_API_KEY?.trim();
  if (!key) return fail('OPENWEATHER_API_KEY');
  let raw: unknown;
  try { raw = JSON.parse(env.HOME_LOCATION ?? ''); } catch { return fail('HOME_LOCATION'); }
  const home = HomeLocationSchema.safeParse(raw);
  return home.success ? { home: home.data, source: openWeather(key, home.data) } : fail('HOME_LOCATION');
}
