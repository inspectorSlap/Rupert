import { settings } from '../../profile/settings';
import * as logger from 'firebase-functions/logger';
import { DataAdapter, NormalizedReading } from './base';
import { SignalReader } from '../../signals/reader';
import { getLocationSettings } from '../../location/settings';
const DEFAULT_LAT = settings.weatherLatitude;
const DEFAULT_LON = settings.weatherLongitude;

const OWM_BASE = 'https://api.openweathermap.org/data/3.0/onecall';

type WeatherLocation = { lat: number; lon: number; source: 'device' | 'default_home'; ageMin: number | null };

async function getLocation(): Promise<WeatherLocation> {
  const followPhone = (await getLocationSettings()).weatherFollowsPhone;
  if (followPhone) try {
    const loc: any = (await SignalReader.current('location'))?.value.device;
    const lonVal: number | undefined = (typeof loc?.lng === 'number' ? loc.lng
      : typeof loc?.lon === 'number' ? loc.lon : undefined);
    if (typeof loc?.lat === 'number' && typeof lonVal === 'number') {
      const updatedMs = loc?.updatedAt?.toMillis?.() ?? (loc?.updatedAt ? new Date(loc.updatedAt).getTime() : null);
      const ageMin = updatedMs ? Math.max(0, Math.round((Date.now() - updatedMs) / 60000)) : null;
      return { lat: loc.lat, lon: lonVal, source: 'device', ageMin };
    }
  } catch (err) {
    logger.warn('openweather: failed to read device location, using defaults', { err });
  }
  return {
    lat: parseFloat(String(process.env.OPENWEATHER_LAT ?? DEFAULT_LAT)),
    lon: parseFloat(String(process.env.OPENWEATHER_LON ?? DEFAULT_LON)),
    source: 'default_home',
    ageMin: null,
  };
}

export class OpenWeatherAdapter implements DataAdapter {
  id = 'openweather';
  readonly signal = 'weather' as const;
  name = 'OpenWeatherMap';
  pollIntervalMinutes = 60;
  priorityThreshold = undefined;
  inUse = () => process.env.OPENWEATHER_API_KEY?.trim() !== 'none';

  async fetch(): Promise<any[]> {
    const key = process.env.OPENWEATHER_API_KEY;
    if (!key) throw new Error('OPENWEATHER_API_KEY not set');

    const { lat, lon, source, ageMin } = await getLocation();
    const url = `${OWM_BASE}?lat=${lat}&lon=${lon}&appid=${key}&units=imperial&exclude=minutely`;

    logger.debug('Fetching OpenWeatherMap One Call 3.0', { lat, lon, source });
    const [res, nws] = await Promise.all([fetch(url), usCovers(lat, lon) ? fetchNwsPointAlerts(lat, lon) : []]);
    if (!res.ok) {
      throw new Error(`OpenWeatherMap fetch failed: ${res.status} ${res.statusText}`);
    }
    return [{ ...(await res.json()), _lat: lat, _lon: lon, _locSource: source, _locAgeMin: ageMin, _nws: nws }];
  }

  normalize(raw: any[]): NormalizedReading[] {
    const d = raw[0];
    const cur = d.current;
    const temp = cur.temp;
    const description = cur.weather?.[0]?.description ?? 'unknown';

    const hourlyForecast = (d.hourly ?? [])
      .filter((_: any, i: number) => i % 3 === 0)
      .slice(0, 8)
      .map((h: any) => ({
        dt: h.dt,
        temp: Math.round(h.temp),
        feelsLike: Math.round(h.feels_like),
        precipProbability: h.pop ?? 0,
        precipAmountMm: Math.round(((h.rain?.['1h'] ?? 0) + (h.snow?.['1h'] ?? 0)) * 100) / 100,
        description: h.weather?.[0]?.description,
        windSpeed: h.wind_speed,
      }));

    const dailyForecast = (d.daily ?? []).slice(0, 7).map((day: any) => ({
      dt: day.dt,
      tempMin: Math.round(day.temp?.min ?? 0),
      tempMax: Math.round(day.temp?.max ?? 0),
      precipProbabilityDayMax: day.pop ?? 0,
      precipAmountMm: Math.round(((day.rain ?? 0) + (day.snow ?? 0)) * 100) / 100,
      description: day.weather?.[0]?.description,
      uvi: day.uvi,
      humidity: day.humidity,
    }));

    const owmAlerts = (d.alerts ?? []).map((a: any) => ({
      event: a.event,
      scope: 'area alert — issued for a county/zone that contains this point, not point-specific',
      issuer: a.sender_name ?? 'government weather service',
      start: a.start,
      end: a.end,
      description: a.description?.slice(0, 300),
      source: 'owm',
    }));
    const alerts = activeAlerts(mergeAlerts(owmAlerts, Array.isArray(d._nws) ? d._nws : []), Math.floor(Date.now() / 1000));

    const hourAmt = (h: any) => (h?.rain?.['1h'] ?? 0) + (h?.snow?.['1h'] ?? 0);
    const sumNext = (n: number) => Math.round((d.hourly ?? []).slice(0, n).reduce((s: number, h: any) => s + hourAmt(h), 0) * 100) / 100;
    const rain = {
      nowMmH: Math.round(((cur.rain?.['1h'] ?? 0) + (cur.snow?.['1h'] ?? 0)) * 100) / 100,
      next1hMm: sumNext(1), next3hMm: sumNext(3), next6hMm: sumNext(6),
      weatherCode: typeof cur.weather?.[0]?.id === 'number' ? cur.weather[0].id : null,
      maxNext3hCode: Math.max(0, ...(d.hourly ?? []).slice(0, 3).map((h: any) => (typeof h.weather?.[0]?.id === 'number' ? h.weather[0].id : 0))),
    };

    return [
      {
        adapterId: this.id,
        timestamp: new Date(),
        value: temp,
        unit: '°F',
        label: `${description}, ${Math.round(temp)}°F`,
        metadata: {
          humidity: cur.humidity,
          feelsLike: cur.feels_like,
          windSpeed: cur.wind_speed,
          uvIndex: cur.uvi,
          pressure: cur.pressure,
          description,
          lat: d._lat,
          lon: d._lon,
          locationSource: d._locSource ?? 'default_home',
          locationAgeMin: d._locAgeMin ?? null,
          sunrise: cur.sunrise,
          sunset: cur.sunset,
          hourlyForecast,
          dailyForecast,
          rain,
          ...(alerts.length > 0 ? { alerts } : {}),
        },
      },
    ];
  }
}

// Latitude and longitude, from and to. They reach a little over the borders: there the service answers with no alerts.
const US_BOXES = [
  [24, 50, -125, -66], [51, 72, -180, -129], [51, 54, 172, 180], // the 48 states, Alaska and its last islands
  [18, 23, -161, -154], [17, 19, -68, -64], [13, 21, 144, 147], [-15, -10, -172, -168], // Hawaii, Puerto Rico, Guam, American Samoa
];
/** Whether the US weather service covers a place. Elsewhere the only alerts are the ones OpenWeather passes on. */
export const usCovers = (lat: number, lon: number): boolean =>
  US_BOXES.some(([south, north, west, east]) => lat >= south! && lat <= north! && lon >= west! && lon <= east!);

export async function fetchNwsPointAlerts(lat: number, lon: number): Promise<any[]> {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`, {
      headers: { 'User-Agent': 'RupertLife personal assistant (rupert-life)', Accept: 'application/geo+json' }, signal: ctl.signal,
    }).finally(() => clearTimeout(t));
    if (!r.ok) { logger.warn('NWS point alerts fetch failed', { status: r.status }); return []; }
    const j: any = await r.json();
    return (j.features ?? []).map((f: any) => {
      const p = f.properties ?? {};
      const sec = (x: any) => (x ? Math.floor(Date.parse(x) / 1000) : null);
      return {
        event: p.event, severity: p.severity ?? null, urgency: p.urgency ?? null,
        scope: `NWS alert for ${String(p.areaDesc ?? 'this area').slice(0, 120)} — covers ${settings.operatorName}'s current location`,
        issuer: p.senderName ?? 'NWS', start: sec(p.onset ?? p.effective), end: sec(p.ends ?? p.expires),
        description: String(p.headline ?? p.description ?? '').slice(0, 300), source: 'nws',
      };
    });
  } catch (e: any) {
    logger.warn('NWS point alerts fetch error', { err: e?.message });
    return [];
  }
}

export function activeAlerts(alerts: any[], nowSec: number): any[] {
  return alerts.filter(a => { const end = Number(a?.end); return !(a?.end != null && Number.isFinite(end) && end < nowSec); });
}

export function mergeAlerts(owm: any[], nws: any[]): any[] {
  const key = (a: any) => String(a.event ?? '').toLowerCase();
  const out = new Map<string, any>();
  for (const a of owm) if (a?.event) out.set(key(a), a);
  for (const a of nws) if (a?.event) out.set(key(a), a);
  return [...out.values()];
}
