import * as logger from 'firebase-functions/logger';
import { DataAdapter, NormalizedReading, AdapterThreshold } from './base';

const RTSW_WIND_URL = 'https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json';

function parseNoaaUtc(tag: string): Date {
  const iso = tag.includes('T') ? tag : tag.replace(' ', 'T');
  return new Date(iso.endsWith('Z') ? iso : iso + 'Z');
}

export class SolarWindAdapter implements DataAdapter {
  id = 'solar-wind';
  readonly signal = 'solar' as const;
  name = 'Solar Wind Speed';
  pollIntervalMinutes = 2;
  priorityThreshold: AdapterThreshold = {
    metric: 'speed',
    operator: '>',
    value: 600,
  };

  async fetch(): Promise<any[]> {
    logger.debug('Fetching RTSW solar wind plasma', { url: RTSW_WIND_URL });
    const res = await fetch(RTSW_WIND_URL);
    if (!res.ok) throw new Error(`Solar wind fetch failed: ${res.status} ${res.statusText}`);
    const data: any[] = await res.json();

    const isValid = (r: any) => r && r.proton_speed != null && Number(r.proton_speed) > 0;
    let series = data.filter((r: any) => r.active === true && isValid(r));
    if (series.length < 2) series = data.filter(isValid);
    series.sort((a: any, b: any) => String(a.time_tag).localeCompare(String(b.time_tag)));

    const step = Math.max(1, Math.floor(series.length / 96));
    const sampled = series.filter((_: any, i: number) => i % step === 0);

    return sampled.map((r: any) => ({
      time_tag:    r.time_tag,
      speed:       Number(r.proton_speed),
      density:     Number(r.proton_density),
      temperature: Number(r.proton_temperature),
    }));
  }

  normalize(raw: any[]): NormalizedReading[] {
    if (!raw.length) return [];

    const latest  = raw[raw.length - 1];
    const history = raw.map(r => ({ time: r.time_tag, speed: r.speed, density: r.density }));

    return [
      {
        adapterId: this.id,
        timestamp: parseNoaaUtc(latest.time_tag),
        value:     latest.speed,
        unit:      'km/s',
        label:     `Solar Wind: ${Math.round(latest.speed)} km/s`,
        metadata: {
          timeTag:     parseNoaaUtc(latest.time_tag).toISOString(),
          density:     latest.density,
          temperature: latest.temperature,
          history7d:   history,
        },
      },
    ];
  }
}
