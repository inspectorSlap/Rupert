import * as logger from 'firebase-functions/logger';
import { SignalReader } from '../signals/reader';
import { DAILY_IDS, type DailyId } from '../signals/registry';

const DATA_SOURCE_MAX_DAYS = 4000;
const DATA_SOURCE_ALIASES: Record<string, string> = {
  sleepSessions: 'sleep', bodyReadings: 'body', locationHistory: 'location', dailyMetrics: 'daily', hrvReadings: 'hrv',
};
export const SANDBOX_DATA_SOURCES = ['sleep', 'steps', 'heart-rate', 'hrv', 'recovery', 'body', 'wake', 'samsung-health', 'location', 'daily',
  ...DAILY_IDS] as const;

export async function fetchDataSources(
  sources: Record<string, number>,
): Promise<Record<string, any[]>> {
  const fetched: Record<string, any[]> = {};

  await Promise.all(Object.entries(sources).map(async ([requested, rawDays]) => {
    const days  = Math.min(Math.max(Number(rawDays) || 30, 1), DATA_SOURCE_MAX_DAYS);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const window = { from: since.toISOString().slice(0, 10), to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) };
    const source = DATA_SOURCE_ALIASES[requested] ?? requested;
    const newestFirst = <T>(xs: T[]) => [...xs].reverse();

    try {
      switch (source) {
        case 'sleep': case 'steps': case 'heart-rate': case 'hrv': case 'recovery': case 'body': case 'wake': case 'samsung-health': {
          const series = await SignalReader.series(source, window);
          fetched[requested] = newestFirst(series.map(v => ({ date: v.key, ...v.value })));
          break;
        }
        case 'daily': {
          const [st, hr, hv, rc] = await Promise.all([
            SignalReader.series('steps', window), SignalReader.series('heart-rate', window),
            SignalReader.series('hrv', window), SignalReader.series('recovery', window),
          ]);
          const byDate = new Map<string, Record<string, any>>();
          const put = (date: string, fields: Record<string, any>) => byDate.set(date, { ...(byDate.get(date) ?? { date }), ...fields });
          for (const v of st) put(v.key, { steps: v.value.steps, stepsBySource: v.value.stepsBySource });
          for (const v of hr) put(v.key, { restingHeartRate: v.value.restingHeartRate, currentHeartRate: v.value.currentHeartRate });
          for (const v of hv) put(v.key, { avgSleepHrv: v.value.nightlyHrvMs, hrvAvg: v.value.hrvAvg });
          for (const v of rc) { const { date: _d, ...rest } = v.value; put(v.key, rest); }
          fetched[requested] = [...byDate.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
          break;
        }
        case 'location': {
          const loc = await SignalReader.locationWindow(since.toISOString(), 500);
          fetched[requested] = loc.value.stops;
          break;
        }
        default:
          if ((DAILY_IDS as readonly string[]).includes(source)) {
            const rows = await SignalReader.daily(source as DailyId, window);
            fetched[requested] = newestFirst(rows.map(v => ({ date: v.key, ...v.value })));
            break;
          }
          logger.warn('fetchDataSources: unknown data source requested', { requested });
      }
    } catch (err: any) {
      logger.warn('fetchDataSources: fetch failed', { requested, err: err?.message });
      fetched[requested] = [];
    }
  }));

  return fetched;
}
