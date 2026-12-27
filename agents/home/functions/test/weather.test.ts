import { describe, expect, it, vi } from 'vitest';
import { WeatherDataSchema, type TopicContent } from '../src/contracts/home-data-v1';
import { conditionOf, openWeather, parseOneCall } from '../src/weather/openweather';
import { projectWeather } from '../src/weather/project';
import { configuredWeather, refreshWeather } from '../src/weather/refresh';
import { SourceError, type Forecast } from '../src/weather/source';

const HOME = { lat: 1.5, lon: 2.5, timeZone: 'America/New_York', label: 'Home' };
const H = 3_600_000;
const forecast = (fromMs: number, hours = 48): Forecast => ({
  now: { temp: 41.4, condition: 'clear' },
  hourly: Array.from({ length: hours }, (_, i) => ({ atMs: Math.floor(fromMs / H) * H + i * H, temp: 40.6 - i, condition: 'cloudy' as const })),
  daily: Array.from({ length: 8 }, (_, i) => ({ atMs: Math.floor(fromMs / H) * H + i * 24 * H, high: 47.5, low: 32.6, condition: 'rain' as const })),
});

describe('projectWeather', () => {
  const now = Date.parse('2026-12-06T22:40:00Z');
  it('shows the hours to come, today in `current` and the days after it', () => {
    const w = WeatherDataSchema.parse(projectWeather(forecast(now), HOME, now));
    expect(w.current).toEqual({ temp: 41, condition: 'clear', high: 48, low: 33 });
    expect(w.hourly).toHaveLength(12);
    expect(w.hourly[0]).toEqual({ at: '2026-12-06T18:00:00-05:00', temp: 40, condition: 'cloudy' });
    expect(w.daily.map((d) => d.date)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  });

  it.each([
    ['back', '2026-11-01T03:30:00Z', ['T01:00:00-04:00', 'T01:00:00-05:00']],
    ['forward', '2026-03-08T05:30:00Z', ['T01:00:00-05:00', 'T03:00:00-04:00']],
  ])('stays valid when the clocks go %s', (_, at, pair) => {
    const ms = Date.parse(at);
    const w = WeatherDataSchema.parse(projectWeather(forecast(ms), HOME, ms));
    const times = w.hourly.map((h) => h.at.slice(10));
    expect(times.slice(times.indexOf(pair[0]!), times.indexOf(pair[0]!) + 2)).toEqual(pair);
  });

  it('stops at a hole instead of publishing rows that are not an hour apart', () => {
    const f = forecast(now);
    f.hourly.splice(4, 1);
    expect(projectWeather(f, HOME, now).hourly).toHaveLength(3);
  });

  it('says null, not zero, when the source has no today', () => {
    const f = forecast(now);
    f.daily = f.daily.slice(1);
    expect(projectWeather(f, HOME, now).current).toMatchObject({ high: null, low: null });
  });
});

describe('OpenWeather', () => {
  const w = (id: number) => [{ id, description: 'x' }];
  const reply = { lat: 1.5, current: { temp: 40, weather: w(800) }, hourly: [{ dt: 10, temp: 1, weather: w(511) }], daily: [{ dt: 10, temp: { min: 1, max: 2, day: 2 }, weather: w(601) }] };

  it('reads what it needs and drops the rest', () => {
    expect(parseOneCall(reply)).toEqual({ now: { temp: 40, condition: 'clear' }, hourly: [{ atMs: 10_000, temp: 1, condition: 'sleet' }], daily: [{ atMs: 10_000, high: 2, low: 1, condition: 'snow' }] });
    expect(conditionOf(9999)).toBe('unknown');
  });

  it('never puts the key or the coordinates in an error', async () => {
    const failing = (f: typeof fetch) => openWeather('SECRET-KEY', HOME, f)().catch((e: unknown) => e as SourceError);
    const errs = [
      await failing(vi.fn(async (u: unknown) => { throw new Error(`failed ${String(u)}`); }) as never),
      await failing(vi.fn(async () => new Response('SECRET-KEY', { status: 500 })) as never),
      await failing(vi.fn(async () => new Response('SECRET-KEY', { status: 401 })) as never),
      await failing(vi.fn(async () => new Response('not json')) as never),
    ] as SourceError[];
    expect(errs.map((e) => e.reason)).toEqual(['source-unreachable', 'source-error', 'not-configured', 'source-error']);
    for (const e of errs) expect(`${e.message} ${e.stack}`).not.toMatch(/SECRET-KEY|lat=|1\.5/);
  });
});

describe('refreshWeather', () => {
  const now = Date.parse('2026-12-06T22:40:00.500Z');
  const run = async (source: () => Promise<Forecast>) => {
    const publish = vi.fn(async (_: TopicContent) => null);
    await refreshWeather({ home: HOME, source, publish, now: () => now, retryDelayMs: 0 });
    expect(publish).toHaveBeenCalledTimes(1);
    return publish.mock.calls[0]![0];
  };

  it('publishes after one failure, and says unavailable after two', async () => {
    const once = vi.fn().mockRejectedValueOnce(new SourceError('source-error', 'x')).mockResolvedValue(forecast(now));
    expect(await run(once)).toMatchObject({ status: 'ok', fetchedAt: '2026-12-06T22:40:00Z' });
    expect(await run(() => Promise.reject(new SourceError('source-unreachable', 'x')))).toMatchObject({ status: 'unavailable', reason: 'source-unreachable', data: null });
  });

  it('says not-configured without a key or a home, and does not retry that', async () => {
    const env = { OPENWEATHER_API_KEY: 'k', HOME_LOCATION: JSON.stringify(HOME) };
    for (const broken of [{}, { ...env, OPENWEATHER_API_KEY: '' }, { ...env, HOME_LOCATION: '{' }, { ...env, HOME_LOCATION: '{"lat":1}' }]) {
      const source = vi.fn(configuredWeather(broken).source);
      expect(await run(source)).toMatchObject({ status: 'unavailable', reason: 'not-configured' });
      expect(source).toHaveBeenCalledTimes(1);
    }
    expect(configuredWeather(env).home).toEqual(HOME);
  });
});
