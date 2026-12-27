import { db, admin } from '../firestore/admin';

import { RAW } from '../signals/raw-collections';
import { refreshDay, DAILY_METRIC_SIGNALS } from './refresh';
import { chosenSleepSource, nightFromPhone, saveNight } from './sleep-source';

export interface WriteOpts { refresh?: boolean }

export interface HealthConnectSleep { startTime: string; endTime: string; totalDurationMinutes: number | null }

export function withHealthConnectSleep(prev: HealthConnectSleep[], s: HealthConnectSleep): HealthConnectSleep[] | null {
  const same = prev.find(p => p.startTime === s.startTime);
  if (same && same.endTime === s.endTime && same.totalDurationMinutes === s.totalDurationMinutes) return null;
  return [...prev.filter(p => p.startTime !== s.startTime), s].sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export async function saveHealthConnectSleep(sessionDate: string, session: any, opts: WriteOpts = {}): Promise<void> {
  const entry: HealthConnectSleep = {
    startTime: String(session.startTime),
    endTime: String(session.endTime),
    totalDurationMinutes: typeof session.totalDurationMinutes === 'number' ? session.totalDurationMinutes
      : typeof session.durationMinutes === 'number' ? session.durationMinutes : null,
  };
  const ref = db.collection(RAW.sleepSessions).doc(sessionDate);
  if (await chosenSleepSource() === 'phone') {
    // The longest sleep that ended on this day is the night. A nap is a shorter one, so it never replaces it.
    const have = await ref.get();
    const night = nightFromPhone(sessionDate, session);
    const same = have.exists && have.get('startTime') === night.startTime;
    if (same && have.get('endTime') === night.endTime) return;
    if (have.exists && have.get('startTime') && !same && (have.get('totalDurationMinutes') ?? 0) >= night.totalDurationMinutes) return;
    if (await saveNight('phone', sessionDate, night) && opts.refresh !== false) await refreshDay(sessionDate, ['sleep']);
    return;
  }
  const changed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || !snap.get('startTime')) return false;
    const next = withHealthConnectSleep((snap.get('healthConnectSessions') ?? []) as HealthConnectSleep[], entry);
    if (!next) return false;
    tx.set(ref, { healthConnectSessions: next }, { merge: true });
    return true;
  });
  if (changed && opts.refresh !== false) await refreshDay(sessionDate, ['sleep']);
}

export async function saveHrvReadings(sessionDate: string, readings: any[]): Promise<void> {
  const col = db.collection(RAW.hrvReadings);
  await Promise.all(
    readings.map(r =>
      col.add({
        adapterId: 'galaxy-ring',
        timestamp: r.timestamp,
        value: r.rmssd,
        unit: 'ms',
        sessionDate,
      })
    )
  );
}

export async function saveDailyMetrics(sessionDate: string, metrics: any, source?: string, stepsAtMs?: number, opts: WriteOpts = {}): Promise<void> {
  const now = admin.firestore.Timestamp.now();
  const { steps: _sourcedSteps, ...metricsNoSteps } = metrics ?? {};
  if (Object.keys(metricsNoSteps).length) {
    await db.collection(RAW.dailyMetrics).doc(sessionDate).set(
      { ...metricsNoSteps, sessionDate, date: sessionDate, updatedAt: now }, { merge: true });
  }
  if (typeof metrics?.steps === 'number') {
    await recordSteps(sessionDate, source ?? 'android_bridge', metrics.steps, stepsAtMs, { refresh: false });
  }
  if (opts.refresh !== false) await refreshDay(sessionDate, DAILY_METRIC_SIGNALS);
}

export async function recordSteps(sessionDate: string, source: string, value: number, atMs?: number, opts: WriteOpts = {}): Promise<void> {
  await writeSteps(sessionDate, source, value, atMs);
  if (opts.refresh !== false) await refreshDay(sessionDate, ['steps']);
}

export function stepsWinner(bySource: Record<string, { value: number; asOf?: { toMillis?: () => number } }>): { source: string | null; value: number } {
  const ranked = Object.entries(bySource)
    .filter(([, v]) => typeof v?.value === 'number' && Number.isFinite(v.value))
    .sort((a, b) => (b[1].value - a[1].value) || ((b[1].asOf?.toMillis?.() ?? 0) - (a[1].asOf?.toMillis?.() ?? 0)));
  return ranked.length ? { source: ranked[0][0], value: ranked[0][1].value } : { source: null, value: 0 };
}

async function writeSteps(sessionDate: string, source: string, value: number, atMs?: number): Promise<void> {
  const ref = db.collection(RAW.dailyMetrics).doc(sessionDate);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing: Record<string, { value: number; asOf?: admin.firestore.Timestamp }> = snap.data()?.stepsBySource ?? {};
    const prev = existing[source];
    const asOf = atMs != null
      ? admin.firestore.Timestamp.fromMillis(atMs)
      : ((prev && prev.value === value && prev.asOf) ? prev.asOf : admin.firestore.Timestamp.now());
    const bySource = { ...existing, [source]: { value, asOf } };
    tx.set(ref, { steps: stepsWinner(bySource).value, stepsBySource: bySource, sessionDate, date: sessionDate, updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
  });
}

export async function recordCurrentHr(sessionDate: string, source: string, value: number, atMs?: number, opts: WriteOpts = {}): Promise<void> {
  await writeCurrentHr(sessionDate, source, value, atMs);
  if (opts.refresh !== false) await refreshDay(sessionDate, ['heart-rate']);
}

async function writeCurrentHr(sessionDate: string, source: string, value: number, atMs?: number): Promise<void> {
  const ref = db.collection(RAW.dailyMetrics).doc(sessionDate);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing: Record<string, { value: number; asOf?: admin.firestore.Timestamp }> = snap.data()?.currentHrBySource ?? {};
    const prev = existing[source];
    const asOf = atMs != null
      ? admin.firestore.Timestamp.fromMillis(atMs)
      : ((prev && prev.value === value && prev.asOf) ? prev.asOf : admin.firestore.Timestamp.now());
    const bySource = { ...existing, [source]: { value, asOf } };
    const winner = Object.values(bySource).sort((a, b) => (b.asOf?.toMillis?.() ?? 0) - (a.asOf?.toMillis?.() ?? 0))[0];
    tx.set(ref, {
      currentHeartRate:   winner.value,
      currentHeartRateAt: Math.floor((winner.asOf?.toMillis?.() ?? Date.now()) / 1000),
      currentHrBySource:  bySource,
      sessionDate, date: sessionDate, updatedAt: admin.firestore.Timestamp.now(),
    }, { merge: true });
  });
}

export async function saveStepRecords(sessionDate: string, records: Array<{ origin: string; start: string; end: string; count: number }>): Promise<void> {
  await db.collection(RAW.phoneStepRecords).doc(sessionDate).set({ sessionDate, records, receivedAt: admin.firestore.Timestamp.now() });
}

export async function saveRawIngest(deviceId: string, sessionDate: string, payload: any): Promise<void> {
  await db.collection(RAW.rawHealthIngests).add({
    deviceId,
    sessionDate,
    payload,
    ingestedAt: admin.firestore.Timestamp.now(),
  });
}
