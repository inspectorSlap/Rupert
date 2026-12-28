import * as logger from 'firebase-functions/logger';
import { kpSlotTime } from '../../signals/solar-view';
import { DataAdapter, NormalizedReading, AdapterThreshold } from './base';

const KP_HISTORY_URL  = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
const KP_FORECAST_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json';

const parseMs = (timeTag: string): number => Date.parse(kpSlotTime(timeTag));

function extractRow(obj: any): { time: string; kp: number } | null {
  try {
    const time = obj.time_tag;
    const kp   = parseFloat(obj.Kp ?? obj.kp);
    if (!time || isNaN(kp)) return null;
    return { time: kpSlotTime(String(time)), kp };
  } catch {
    return null;
  }
}

export class NoaaKpAdapter implements DataAdapter {
  id = 'noaa-kp';
  readonly signal = 'solar' as const;
  name = 'NOAA Kp Geomagnetic Index';
  pollIntervalMinutes = 15;
  priorityThreshold: AdapterThreshold = {
    metric: 'kp',
    operator: '>=',
    value: 5,
  };

  async fetch(): Promise<any[]> {
    logger.debug('Fetching NOAA Kp history + forecast');

    const [histRes, fcstRes] = await Promise.all([
      fetch(KP_HISTORY_URL),
      fetch(KP_FORECAST_URL),
    ]);
    if (!histRes.ok) throw new Error(`NOAA Kp history fetch failed: ${histRes.status}`);
    if (!fcstRes.ok) throw new Error(`NOAA Kp forecast fetch failed: ${fcstRes.status}`);

    const histRaw: any[] = await histRes.json();
    const fcstRaw: any[] = await fcstRes.json();

    if (!Array.isArray(histRaw) || !Array.isArray(fcstRaw)) {
      throw new Error('NOAA Kp response is not an array');
    }

    const now          = Date.now();
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;

    const history = histRaw
      .map(extractRow)
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .filter(r => parseMs(r.time) >= sevenDaysAgo)
      .slice(-56);

    const forecast = fcstRaw
      .map(extractRow)
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .filter(r => parseMs(r.time) >= now)
      .slice(0, 24);

    if (!history.length) {
      logger.warn('noaa-kp: history came back empty after filtering', {
        rawCount: histRaw.length,
        sample: histRaw.slice(0, 2),
      });
    }

    return [{ history, forecast }];
  }

  normalize(raw: any[]): NormalizedReading[] {
    const { history, forecast } = raw[0];
    if (!history.length) return [];

    const latest = history[history.length - 1];

    return [
      {
        adapterId: this.id,
        timestamp: new Date(parseMs(latest.time)),
        value: latest.kp,
        unit: 'Kp',
        label: `Kp: ${latest.kp.toFixed(1)}`,
        metadata: {
          timeTag:     latest.time,
          history7d:   history,
          forecast72h: forecast,
        },
      },
    ];
  }
}
