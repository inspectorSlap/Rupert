import { runDailyRollups } from '../signals/daily';
import { etDateOf } from '../signals/derive/daily';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { RAW, RAW_SUB } from '../signals/raw-collections';
import { COL } from '../firestore/collections';
import { publishSignalOutput } from '../signals/outputs';
import { SIGNALS, SIGNAL_IDS } from '../signals/registry';
import { deriveReading, deriveHysteresis } from '../signals/derive/environment';
import { readAdapterReadings } from '../signals/raw-read';
import { withStopIdentities } from '../location/stop-identity';
import {
  deriveSleep, deriveSteps, deriveHeartRate, deriveRecovery, deriveHrv, deriveBody,
} from '../signals/derive/health';
import { addDays } from '../platform/local-time';
import { POLL_WINDOW_MS, workDay } from '../environment/adapters/github';
import { daysAgo } from '../utils/date';

export type DaySignal = 'sleep' | 'steps' | 'heart-rate' | 'hrv' | 'recovery';
export const DAILY_METRIC_SIGNALS: DaySignal[] = ['steps', 'heart-rate', 'hrv', 'recovery'];
export const ALL_DAY_SIGNALS: DaySignal[] = ['sleep', ...DAILY_METRIC_SIGNALS];

const HRV_WINDOW_DAYS = 30;

const sourcesOf = (doc: Record<string, any>, bySourceField?: string): string[] => {
  const s = new Set<string>();
  if (typeof doc.source === 'string') s.add(doc.source);
  if (bySourceField && doc[bySourceField]) for (const k of Object.keys(doc[bySourceField])) s.add(k);
  return [...s];
};

async function refreshOne(signal: DaySignal, date: string, daily: Record<string, any> | null, sleep: Record<string, any> | null): Promise<void> {
  const from = (c: string) => [`${c}/${date}`];
  switch (signal) {
    case 'sleep':
      if (!sleep) return;
      return publishSignalOutput('sleep', date, deriveSleep(sleep), { from: from(RAW.sleepSessions), sources: sourcesOf(sleep) });
    case 'steps':
      if (!daily) return;
      return publishSignalOutput('steps', date, deriveSteps(date, daily), { from: from(RAW.dailyMetrics), sources: sourcesOf(daily, 'stepsBySource') });
    case 'heart-rate':
      if (!daily) return;
      return publishSignalOutput('heart-rate', date, deriveHeartRate(date, daily), { from: from(RAW.dailyMetrics), sources: sourcesOf(daily, 'currentHrBySource') });
    case 'recovery':
      if (!daily) return;
      return publishSignalOutput('recovery', date, deriveRecovery(date, daily), { from: from(RAW.dailyMetrics), sources: sourcesOf(daily) });
    case 'hrv': {
      if (!daily) return;
      const since = addDays(date, -HRV_WINDOW_DAYS);
      const prior = await db.collection(RAW.dailyMetrics).where('date', '>=', since).where('date', '<', date).get();
      const recent = prior.docs.map(d => d.data());
      const spots = await intradaySpots(date);
      return publishSignalOutput('hrv', date, deriveHrv(date, daily, recent, spots), {
        from: [...from(RAW.dailyMetrics), `${RAW.dailyMetrics}/[${since}..${date})`], sources: sourcesOf(daily),
      });
    }
  }
}

async function intradaySpots(date: string): Promise<Record<string, any>[]> {
  const now = Date.now();
  const isRecent = date > daysAgo(2);
  const q = isRecent
    ? db.collection(RAW.hrvReadings).where('timestamp', '>=', admin.firestore.Timestamp.fromMillis(now - 86_400_000)).orderBy('timestamp', 'desc').limit(50)
    : db.collection(RAW.hrvReadings).where('sessionDate', '==', date).limit(500);
  return (await q.get()).docs.map(d => d.data());
}

export async function refreshDay(date: string, signals: DaySignal[] = ALL_DAY_SIGNALS): Promise<void> {
  try {
    const needDaily = signals.some(s => s !== 'sleep');
    const [dailySnap, sleepSnap] = await Promise.all([
      needDaily ? db.collection(RAW.dailyMetrics).doc(date).get() : null,
      signals.includes('sleep') ? db.collection(RAW.sleepSessions).doc(date).get() : null,
    ]);
    const daily = dailySnap?.exists ? dailySnap.data()! : null;
    const sleep = sleepSnap?.exists ? sleepSnap.data()! : null;
    await Promise.all(signals.map(s => refreshOne(s, date, daily, sleep)));
  } catch (err: any) {
    logger.error('signal refresh failed — outputs may be stale', { date, signals, err: err?.message });
  }
}

export async function refreshBody(date: string): Promise<void> {
  try {
    const [today, prior] = await Promise.all([
      db.collection(RAW.bodyReadings).where('date', '==', date).get(),
      db.collection(RAW.bodyReadings).where('date', '<', date).orderBy('date', 'desc').limit(1).get(),
    ]);
    if (today.empty) return;
    const latest = today.docs.map(d => d.data())
      .sort((a, b) => (b.recordedAt?.toMillis?.() ?? 0) - (a.recordedAt?.toMillis?.() ?? 0))[0];
    const previous = prior.empty ? null : prior.docs[0].data();
    await publishSignalOutput('body', date, deriveBody(latest, previous), {
      from: today.docs.map(d => `${RAW.bodyReadings}/${d.id}`), sources: [String(latest.source)],
    });
  } catch (err: any) {
    logger.error('body signal refresh failed — output may be stale', { date, err: err?.message });
  }
}

const LOCATION_STOP_WINDOW_MS = 48 * 3_600_000;

export async function refreshLocation(): Promise<void> {
  try {
    const since = new Date(Date.now() - LOCATION_STOP_WINDOW_MS).toISOString();
    const [deviceSnap, stopsSnap] = await Promise.all([
      db.collection(COL.devices).doc('primary').get(),
      db.collection(RAW.locationHistory).where('type', '==', 'stop').where('arrivedAt', '>=', since)
        .orderBy('arrivedAt', 'desc').limit(60).get(),
    ]);
    const device = (deviceSnap.exists ? deviceSnap.get('location') : null) ?? null;
    const stops = await withStopIdentities(stopsSnap.docs.map(d => ({ id: d.id, ...(d.data() as any) })));
    await publishSignalOutput('location', 'current', { device, stops, stopsSince: since }, {
      from: [`${COL.devices}/primary.location`, `${RAW.locationHistory}?type=stop&arrivedAt>=${since}`],
      sources: ['rupert_director'],
    });
  } catch (err: any) {
    logger.error('location signal refresh failed — output may be stale', { err: err?.message });
  }
}

export async function seedLatestSignals(): Promise<string[]> {
  const done: string[] = [];
  const tsDate = (t: any) => (t?.toDate ? t.toDate() : new Date(t));

  for (const id of SIGNAL_IDS) {
    const def: any = SIGNALS[id];
    if (def.kind === 'passthrough' && def.adapters?.length === 1) {
      const st = (await db.collection(RAW.adapterState).doc(def.adapters[0]).get()).data();
      const r = st?.lastReading;
      if (!r) continue;
      await publishSignalOutput(id as 'xray' | 'weather' | 'work-activity', 'current',
        deriveReading({ value: r.value, unit: r.unit, label: r.label, timestamp: tsDate(r.timestamp), metadata: r.metadata }),
        { from: [`${RAW.adapterState}/${def.adapters[0]}.lastReading`], sources: [def.adapters[0]] });
      done.push(id);
    }
  }

  const s = await db.collection(COL.scripts).where('functionName', '==', 'solar-storm').limit(1).get();
  if (!s.empty) {
    const d = s.docs[0];
    const at = d.get('lastRunAt')?.toDate?.() ?? new Date();
    const readings = await readAdapterReadings(['noaa-kp', 'noaa-bz', 'solar-wind']);
    await publishSignalOutput('solar', 'current', deriveHysteresis(d.get('thresholds') ?? [], d.get('currentState') ?? {}, d.get('lastResult') ?? {}, at, readings),
      { from: [`scripts/${d.id}`, 'signalThresholdEvents'], sources: ['noaa-kp', 'noaa-bz', 'solar-wind'] });
    done.push('solar');
  }

  const cal = await db.collection(RAW.calendarCache).doc('personal').get();
  if (cal.exists) {
    await publishSignalOutput('calendar', 'current', { events: cal.get('events') ?? [], syncedAt: cal.get('syncedAt')?.toDate?.().toISOString() ?? null },
      { from: [`${RAW.calendarCache}/personal`], sources: ['google-calendar'] });
    done.push('calendar');
  }

  const agents: Record<string, Record<string, unknown>> = {};
  for (const a of (await db.collection(RAW.agent_status).listDocuments())) {
    const snap = await a.collection(RAW_SUB.snapshots).orderBy('receivedAt', 'desc').limit(1).get();
    if (!snap.empty) agents[a.id] = snap.docs[0].data();
  }
  if (Object.keys(agents).length) {
    await publishSignalOutput('workload', 'current', { agents }, { from: [`${RAW.agent_status}/*/${RAW_SUB.snapshots}`], sources: Object.keys(agents) });
    done.push('workload');
  }

  const pr = await db.collection(RAW.environmentReadings).where('adapterId', '==', 'prusa').orderBy('timestamp', 'desc').limit(1).get();
  if (!pr.empty) {
    const m: any = pr.docs[0].get('metadata') ?? {};
    await publishSignalOutput('printer', 'current', {
      todayCount: m.todayCount ?? 0, weekCount: m.weekCount ?? 0, monthCount: m.monthCount ?? 0, lastPrintAt: m.lastPrintAt ?? null,
      recentPrints: m.recentPrints ?? [], printerState: m.printerState ?? null, currentJob: m.currentJob ?? null,
    }, { from: [`${RAW.environmentReadings}/${pr.docs[0].id}`], sources: ['prusa-bridge'] });
    done.push('printer');
  }
  const nights = await db.collection(RAW.sleepSessions).orderBy('sessionDate', 'desc').limit(5).get();
  const woken = nights.docs.map(d => d.data()).find(d => d.wakeConfirmedEnd);
  if (woken) {
    await publishSignalOutput('wake', String(woken.sessionDate), {
      sessionDate: String(woken.sessionDate), wakeConfirmedEnd: woken.wakeConfirmedEnd ?? null, wakeConfirmedAt: woken.wakeConfirmedAt ?? null,
    }, { from: [`${RAW.sleepSessions}/${woken.sessionDate}`], sources: ['ultrahuman', 'android_bridge'] });
    done.push('wake');
  }
  return done;
}

export async function refreshDailyRollups(now = Date.now()): Promise<Record<string, Record<string, string>>> {
  const day = (offset: number) => etDateOf(now + offset * 86_400_000);
  // Any day a poll since the last run could have added a commit to, which is one day further back than a poll looks.
  const late: Record<string, Record<string, string>> = {};
  for (let d = workDay(new Date(now - POLL_WINDOW_MS - 86_400_000).toISOString()); d < day(-2); d = addDays(d, 1)) late[d] = await runDailyRollups(d, ['work-activity']);
  return {
    ...late,
    [day(-1)]: await runDailyRollups(day(-1)),
    [day(-2)]: await runDailyRollups(day(-2), ['work-activity', 'solar', 'weather', 'ai-usage', 'workload', 'printer', 'life-events']),
    [day(0)]:  await runDailyRollups(day(0), ['calendar']),
  };
}
