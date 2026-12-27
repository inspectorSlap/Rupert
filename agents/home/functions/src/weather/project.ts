// A Forecast as the `weather` topic. Pure: the clock is an argument.
import { DateTime } from 'luxon';
import type { WeatherData } from '../contracts/home-data-v1';
import type { HomeLocation } from './location';
import type { Forecast } from './source';

const HOURS = 12;
const DAYS = 5;
const HOUR_MS = 3_600_000;

export function projectWeather(f: Forecast, home: Pick<HomeLocation, 'timeZone' | 'label'>, nowMs: number): WeatherData {
  const local = (ms: number) => DateTime.fromMillis(ms, { zone: home.timeZone });
  const dateOf = (ms: number): string => local(ms).toFormat('yyyy-MM-dd');
  const today = dateOf(nowMs);
  const todays = f.daily.find((d) => dateOf(d.atMs) === today);

  // The hours still to come. The contract wants rows exactly one real hour apart, so a hole in the source ends the list.
  const ahead = f.hourly.filter((h) => h.atMs > nowMs && h.atMs % HOUR_MS === 0);
  const hole = ahead.findIndex((h, i) => i > 0 && h.atMs - ahead[i - 1]!.atMs !== HOUR_MS);

  return {
    location: home.label,
    units: 'F',
    current: {
      temp: Math.round(f.now.temp), condition: f.now.condition,
      high: todays ? Math.round(todays.high) : null, low: todays ? Math.round(todays.low) : null,
    },
    hourly: (hole < 0 ? ahead : ahead.slice(0, hole)).slice(0, HOURS)
      .map((h) => ({ at: local(h.atMs).toFormat("yyyy-MM-dd'T'HH:mm:ssZZ"), temp: Math.round(h.temp), condition: h.condition })),
    daily: f.daily.filter((d) => dateOf(d.atMs) > today).slice(0, DAYS)
      .map((d) => ({ date: dateOf(d.atMs), high: Math.round(d.high), low: Math.round(d.low), condition: d.condition })),
  };
}
