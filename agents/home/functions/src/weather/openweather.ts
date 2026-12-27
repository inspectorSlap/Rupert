// OpenWeather One Call 3.0, the source RupertLife uses, under RupertHome's own key.
import { z } from 'zod';
import type { Condition } from '../contracts/home-data-v1';
import type { HomeLocation } from './location';
import { SourceError, type Forecast, type WeatherSource } from './source';

const URL_BASE = 'https://api.openweathermap.org/data/3.0/onecall';
const TIMEOUT_MS = 10_000;

// Only what is read. OpenWeather adds fields freely, so unknown ones are dropped, not refused.
const conditions = z.array(z.object({ id: z.number() })).min(1);
const OneCallSchema = z.object({
  current: z.object({ temp: z.number(), weather: conditions }),
  hourly: z.array(z.object({ dt: z.number(), temp: z.number(), weather: conditions })),
  daily: z.array(z.object({ dt: z.number(), temp: z.object({ min: z.number(), max: z.number() }), weather: conditions })),
});

/** OpenWeather's condition codes (openweathermap.org/weather-conditions) in the contract's words. Pure. */
export function conditionOf(id: number): Condition {
  if (id >= 200 && id < 300) return 'thunderstorm';
  if (id >= 300 && id < 400) return 'drizzle';
  if (id === 511 || (id >= 611 && id <= 616)) return 'sleet';
  if (id >= 500 && id < 600) return 'rain';
  if (id >= 600 && id < 700) return 'snow';
  if (id === 701 || id === 711 || id === 721 || id === 741) return 'fog';
  if (id === 771 || id === 781) return 'wind';
  if (id === 800) return 'clear';
  if (id === 801 || id === 802) return 'partly-cloudy';
  if (id === 803 || id === 804) return 'cloudy';
  return 'unknown';
}

/** Pure. Throws a SourceError when the reply isn't the shape we read. */
export function parseOneCall(body: unknown): Forecast {
  const r = OneCallSchema.safeParse(body);
  if (!r.success) throw new SourceError('source-error', `OpenWeather: unexpected reply at ${r.error.issues[0]?.path.join('.') || '(root)'}`);
  const { current, hourly, daily } = r.data;
  return {
    now: { temp: current.temp, condition: conditionOf(current.weather[0]!.id) },
    hourly: hourly.map((h) => ({ atMs: h.dt * 1000, temp: h.temp, condition: conditionOf(h.weather[0]!.id) })),
    daily: daily.map((d) => ({ atMs: d.dt * 1000, high: d.temp.max, low: d.temp.min, condition: conditionOf(d.weather[0]!.id) })),
  };
}

export function openWeather(key: string, home: HomeLocation, fetchFn: typeof fetch = fetch): WeatherSource {
  return async () => {
    const query = new URLSearchParams({ lat: String(home.lat), lon: String(home.lon), appid: key, units: 'imperial', exclude: 'minutely,alerts' });
    let res: Response;
    try {
      res = await fetchFn(`${URL_BASE}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new SourceError('source-unreachable', 'OpenWeather: no answer');   // the original may name the URL, key included
    }
    if (res.status === 401) throw new SourceError('not-configured', 'OpenWeather: the key was refused');
    if (!res.ok) throw new SourceError('source-error', `OpenWeather: HTTP ${res.status}`);
    return parseOneCall(await res.json().catch(() => null));
  };
}
