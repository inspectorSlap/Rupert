import * as logger from 'firebase-functions/logger';
import { DataAdapter, NormalizedReading, AdapterThreshold } from './base';

const RTSW_MAG_URL = 'https://services.swpc.noaa.gov/json/rtsw/rtsw_mag_1m.json';

function parseNoaaUtc(tag: string): Date {
  const iso = tag.includes('T') ? tag : tag.replace(' ', 'T');
  return new Date(iso.endsWith('Z') ? iso : iso + 'Z');
}

export class NoaaBzAdapter implements DataAdapter {
  id = 'noaa-bz';
  readonly signal = 'solar' as const;
  name = 'NOAA Solar Wind Bz (IMF)';
  pollIntervalMinutes = 2;
  priorityThreshold: AdapterThreshold = {
    metric: 'bz',
    operator: '<',
    value: -10,
  };

  async fetch(): Promise<any[]> {
    logger.debug('Fetching RTSW Bz magnetic field', { url: RTSW_MAG_URL });
    const res = await fetch(RTSW_MAG_URL);
    if (!res.ok) throw new Error(`NOAA Bz fetch failed: ${res.status} ${res.statusText}`);
    const data: any[] = await res.json();

    const isValid = (r: any) => r && r.bz_gsm != null && Number.isFinite(Number(r.bz_gsm));
    let series = data.filter((r: any) => r.active === true && isValid(r));
    if (series.length < 2) series = data.filter(isValid);
    series.sort((a: any, b: any) => String(a.time_tag).localeCompare(String(b.time_tag)));

    const step = Math.max(1, Math.floor(series.length / 96));
    const sampled = series.filter((_: any, i: number) => i % step === 0);

    return sampled.map((r: any) => ({
      time_tag: r.time_tag,
      bx: Number(r.bx_gsm),
      by: Number(r.by_gsm),
      bz: Number(r.bz_gsm),
      bt: Number(r.bt),
    }));
  }

  normalize(raw: any[]): NormalizedReading[] {
    if (!raw.length) return [];

    const latest = raw[raw.length - 1];
    const bz = latest.bz;
    const history = raw.map(r => ({ time: r.time_tag, bz: r.bz, bt: r.bt }));

    let label = `Bz: ${bz.toFixed(1)} nT`;
    if (bz < -10) label += ' ⚠ strongly southward';
    else if (bz < -5) label += ' ↓ southward';
    else if (bz > 5) label += ' ↑ northward';

    return [
      {
        adapterId: this.id,
        timestamp: parseNoaaUtc(latest.time_tag),
        value: bz,
        unit: 'nT',
        label,
        metadata: {
          bz:       latest.bz,
          bt:       latest.bt,
          by:       latest.by,
          bx:       latest.bx,
          timeTag:  parseNoaaUtc(latest.time_tag).toISOString(),
          history7d: history,
        },
      },
    ];
  }
}
