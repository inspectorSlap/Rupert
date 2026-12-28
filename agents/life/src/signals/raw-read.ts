import { db, admin } from '../firestore/admin';
import { mapDocs } from '../firestore/db';
import { RAW } from './raw-collections';
import type { BodyReading } from '../ingest/body';
import { deriveReading } from './derive/environment';
import type { SignalOutputs } from './value';
import { localDate } from '../utils/date';

export interface SleepSessionDoc {
  id:                    string;
  sessionDate:           string;
  startTime:             string;
  endTime:               string;
  sleepScore?:           number;
  durationMinutes?:      number;
  totalDurationMinutes?: number;
  stages?:               Array<{ type: string; durationMinutes?: number }>;
  createdAt?:            admin.firestore.Timestamp;
}

export async function getLatestSleepSession(): Promise<SleepSessionDoc | null> {
  const snap = await db.collection(RAW.sleepSessions)
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() } as SleepSessionDoc;
}

export async function getLatestEndedSleepSessionDate(now: Date = new Date()): Promise<string | null> {
  const snap = await db.collection(RAW.sleepSessions)
    .orderBy('sessionDate', 'desc')
    .limit(10)
    .get();
  for (const doc of snap.docs) {
    const end = (doc.data() as any)?.endTime;
    if (end && new Date(end).getTime() <= now.getTime()) {
      return String((doc.data() as any)?.sessionDate ?? doc.id);
    }
  }
  return null;
}

export async function getHrvReadings(since: Date): Promise<any[]> {
  const snap = await db.collection(RAW.hrvReadings)
    .where('timestamp', '>=', admin.firestore.Timestamp.fromDate(since))
    .orderBy('timestamp', 'desc')
    .limit(50)
    .get();
  return mapDocs(snap);
}

export interface DailyMetricsDoc {
  id:                string;
  date:              string;
  steps?:            number;
  restingHeartRate?: number;
  activeCalories?:   number;
  avgSleepHrv?:      number;
  hrvAvg?:           number;
  recoveryIndex?:    number;
  stepsBySource?:    Record<string, { value: number; asOf?: admin.firestore.Timestamp }>;
}

export async function getLatestDailyMetrics(): Promise<DailyMetricsDoc | null> {
  const snap = await db.collection(RAW.dailyMetrics)
    .orderBy('date', 'desc')
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() } as DailyMetricsDoc;
}

export async function getRecentDailyMetrics(days: number): Promise<DailyMetricsDoc[]> {
  const snap = await db.collection(RAW.dailyMetrics)
    .orderBy('date', 'desc')
    .limit(Math.max(1, days))
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as DailyMetricsDoc));
}

export async function getLatestEnvironmentReadings(): Promise<any[]> {
  const adapters = ['noaa-kp', 'noaa-xray', 'solar-wind', 'noaa-bz', 'openweather'];
  const results = await Promise.allSettled(
    adapters.map(adapterId =>
      db.collection(RAW.environmentReadings)
        .where('adapterId', '==', adapterId)
        .orderBy('timestamp', 'desc')
        .limit(1)
        .get()
    )
  );
  return results
    .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled')
    .flatMap(r => r.value.docs.map((d: any) => ({ id: d.id, ...d.data() })));
}

export async function getLatestBodyReading(): Promise<BodyReading & { weight_lb?: number; weight_kg?: number } | null> {
  const snap = await db.collection(RAW.bodyReadings)
    .orderBy('date', 'desc')
    .limit(1)
    .get();
  if (snap.empty) return null;
  return snap.docs[0].data() as any;
}

export async function getBodyReadings(since: Date, limit = 30): Promise<any[]> {
  const sinceDate = localDate(since);
  const snap = await db.collection(RAW.bodyReadings)
    .where('date', '>=', sinceDate)
    .orderBy('date', 'desc')
    .limit(limit)
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function readAdapterReadings(ids: readonly string[]): Promise<Record<string, SignalOutputs['xray']>> {
  const snaps = await Promise.all(ids.map(id => db.collection(RAW.adapterState).doc(id).get()));
  const out: Record<string, SignalOutputs['xray']> = {};
  snaps.forEach((snap, i) => {
    const r = snap.get('lastReading');
    if (!r) return;
    out[ids[i]] = deriveReading({ value: r.value, unit: r.unit, label: r.label, metadata: r.metadata,
      timestamp: r.timestamp?.toDate ? r.timestamp.toDate() : new Date(r.timestamp) });
  });
  return out;
}
