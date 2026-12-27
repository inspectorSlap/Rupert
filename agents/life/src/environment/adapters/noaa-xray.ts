import * as logger from 'firebase-functions/logger';
import { DataAdapter, NormalizedReading, AdapterThreshold } from './base';

const NOAA_XRAY_URL =
  'https://services.swpc.noaa.gov/json/goes/primary/xrays-7-day.json';

function classifyFlux(flux: number): { label: string; numeric: number } {
  if (flux >= 1e-4) return { label: `X${(flux / 1e-4).toFixed(1)}`, numeric: 10 };
  if (flux >= 1e-5) return { label: `M${(flux / 1e-5).toFixed(1)}`, numeric: 5 };
  if (flux >= 1e-6) return { label: `C${(flux / 1e-6).toFixed(1)}`, numeric: 3 };
  if (flux >= 1e-7) return { label: `B${(flux / 1e-7).toFixed(1)}`, numeric: 2 };
  return { label: `A${(flux / 1e-8).toFixed(1)}`, numeric: 1 };
}

export class NoaaXrayAdapter implements DataAdapter {
  id = 'noaa-xray';
  readonly signal = 'xray' as const;
  name = 'NOAA X-ray Flux';
  pollIntervalMinutes = 2;
  priorityThreshold: AdapterThreshold = {
    metric: 'class_numeric',
    operator: '>=',
    value: 5,
  };

  async fetch(): Promise<any[]> {
    logger.debug('Fetching NOAA X-ray flux', { url: NOAA_XRAY_URL });
    const res = await fetch(NOAA_XRAY_URL);
    if (!res.ok) {
      throw new Error(`NOAA X-ray fetch failed: ${res.status} ${res.statusText}`);
    }
    const data: any[] = await res.json();
    if (!Array.isArray(data)) {
      throw new Error('NOAA X-ray response is not an array');
    }

    const filtered = data.filter((entry: any) =>
      (entry.energy ?? '').replace(/\s/g, '') === '0.1-0.8nm'
    );

    if (!filtered.length) {
      logger.warn('noaa-xray: no 0.1-0.8nm entries found', {
        totalEntries: data.length,
        sampleEnergies: [...new Set(data.slice(0, 10).map((e: any) => e.energy))],
      });
    }

    const latest = filtered[filtered.length - 1];
    return latest ? [latest] : [];
  }

  normalize(raw: any[]): NormalizedReading[] {
    if (!raw.length) return [];

    const entry = raw[0];
    const flux  = entry.flux ?? entry.observed_flux ?? 0;
    const { label, numeric } = classifyFlux(flux);

    return [
      {
        adapterId: this.id,
        timestamp: new Date(entry.time_tag),
        value: numeric,
        unit: 'class',
        label,
        metadata: {
          timeTag:  entry.time_tag,
          flux,
          fluxLabel: label,
        },
      },
    ];
  }
}
