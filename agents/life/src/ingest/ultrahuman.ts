import { settings } from '../profile/settings';
import { chosenSleepSource, saveNight } from './sleep-source';
import { forgetPoll, recordPoll } from './environment-poll';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { recordSteps, recordCurrentHr } from './health-store';
import { refreshDay } from './refresh';

import { RAW } from '../signals/raw-collections';
const UH_BASE  = 'https://partner.ultrahuman.com/api/v1/metrics';
const UH_EMAIL = settings.ringAccountEmail;

const STAGE_TYPE: Record<string, string> = {
  deep_sleep:  'DEEP_SLEEP',
  light_sleep: 'LIGHT_SLEEP',
  rem_sleep:   'REM',
  awake:       'AWAKE',
};

const unixToIso = (unixSec: number): string =>
  new Date(unixSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export interface UltrahumanDayResult {
  date:        string;
  ok:          boolean;
  status?:     number;
  hadSleep:    boolean;
  hrvReadings: number;
  sleepScore:  number | null;
  morningAlertnessStatus?: string | null;
  error?:      string;
}

async function fetchUltrahumanDay(date: string, key: string): Promise<Record<string, any> | { __err: number }> {
  const url = `${UH_BASE}?email=${encodeURIComponent(UH_EMAIL)}&date=${date}`;
  const res = await fetch(url, { headers: { Authorization: key } });
  if (!res.ok) return { __err: res.status };
  const j = await res.json() as any;
  const byType: Record<string, any> = {};
  for (const m of (j?.data?.metric_data ?? [])) byType[m.type] = m.object;
  return byType;
}

export function mapUltrahumanDay(byType: Record<string, any>, date: string, asOf: admin.firestore.Timestamp) {
  const stamp = { dataDate: date, asOf, source: 'ultrahuman' as const };

  const S = byType['Sleep'];
  let sleepSession: any = null;
  if (S && S.bedtime_start) {
    const graph: any[] = Array.isArray(S.sleep_graph?.data) ? S.sleep_graph.data : [];
    const stages = graph.map(seg => ({
      type:            STAGE_TYPE[seg.type] ?? String(seg.type).toUpperCase(),
      startTime:       unixToIso(seg.start),
      endTime:         unixToIso(seg.end),
      durationMinutes: Math.round((seg.end - seg.start) / 60),
    }));
    const session = {
      startTime:            unixToIso(S.bedtime_start),
      endTime:              unixToIso(S.bedtime_end),
      sleepScore:           S.sleep_score?.score ?? null,
      totalDurationMinutes: S.total_sleep?.minutes ?? null,
      stages,
      remMinutes:           S.rem_sleep?.minutes ?? null,
      deepMinutes:          S.deep_sleep?.minutes ?? null,
      lightMinutes:         S.light_sleep?.minutes ?? null,
      efficiencyPct:        S.sleep_efficiency?.percentage ?? null,
      restorativePct:       S.restorative_sleep?.percentage ?? null,
      bodyTempC:            S.average_body_temperature?.celsius ?? null,
      tossTurns:            typeof S.toss_turn?.value === 'number' ? S.toss_turn.value : null,
      tossTurnsNote:        typeof S.toss_turn?.subtitle === 'string' ? S.toss_turn.subtitle : null,
      tempDeviationC:       typeof S.temperature_deviation?.celsius === 'number' ? Math.round(S.temperature_deviation.celsius * 100) / 100 : null,
      hrDropTime:           typeof S.hr_drop?.time === 'string' ? S.hr_drop.time : null,
      hrDropBadge:          typeof S.hr_drop?.badge?.text === 'string' ? S.hr_drop.badge.text : null,
      timeInBedMinutes:     typeof S.time_in_bed?.minutes === 'number' ? S.time_in_bed.minutes : null,
      sleepCycles:          Array.isArray(S.sleep_cycles?.cycles) ? S.sleep_cycles.cycles.filter((c: any) => c?.cycleType !== 'none').length || S.sleep_cycles.cycles.length : null,
      scoreContributors:    Array.isArray(S.summary) ? S.summary.map((x: any) => ({ title: String(x.title ?? ''), state: x.state ?? null, score: typeof x.score === 'number' ? x.score : null })) : null,
      scoreTrend:           S.score_trend && typeof S.score_trend === 'object'
        ? { day: S.score_trend.day_avg ?? null, week: S.score_trend.week_avg ?? null, month: S.score_trend.month_avg ?? null, year: S.score_trend.year_avg ?? null }
        : null,
      spo2:                 S.spo2 ?? null,
      _type:                'sleep',
      ...stamp,
    };
    sleepSession = {
      ...session,
      sessionDate: date,
      sessions:    [session],
      ...stamp,
    };
  }

  const hrv = byType['hrv'];
  const hrvReadings: any[] = Array.isArray(hrv?.values)
    ? hrv.values
        .filter((v: any) => v && typeof v.value === 'number' && v.value > 0 && typeof v.timestamp === 'number')
        .map((v: any) => ({
          adapterId: 'ultrahuman',
          timestamp: admin.firestore.Timestamp.fromMillis(v.timestamp * 1000),
          rmssd:     v.value,
          value:     v.value,
          unit:      'ms',
          sessionDate: date,
          ...stamp,
        }))
    : [];

  const stepsObj = byType['steps'];
  const stepsTotal = stepsObj?.total
    ?? (Array.isArray(stepsObj?.values) ? stepsObj.values.reduce((a: number, v: any) => a + (v.value || 0), 0) : null);
  const stepsVals = Array.isArray(stepsObj?.values) ? stepsObj.values.filter((v: any) => typeof v?.timestamp === 'number') : [];
  const stepsAtMs = stepsVals.length ? Math.max(...stepsVals.map((v: any) => v.timestamp)) * 1000 : null;
  const tempVals = byType['temp']?.values;
  const hrSeries: any[] = Array.isArray(byType['hr']?.values) ? byType['hr'].values : [];
  const lastHr = hrSeries.length ? hrSeries[hrSeries.length - 1] : null;
  const dailyMetrics: Record<string, any> = {
    restingHeartRate:    byType['sleep_rhr']?.value ?? byType['night_rhr']?.avg ?? null,
    currentHeartRate:    typeof lastHr?.value === 'number' ? lastHr.value : null,
    currentHeartRateAt:  typeof lastHr?.timestamp === 'number' ? lastHr.timestamp : null,
    hrvAvg:              hrv?.avg ?? byType['avg_sleep_hrv']?.value ?? null,
    avgSleepHrv:         byType['avg_sleep_hrv']?.value ?? null,
    steps:               stepsTotal,
    stepsAtMs,
    recoveryIndex:       byType['recovery_index']?.value ?? null,
    movementIndex:       byType['movement_index']?.value ?? null,
    vo2Max:              byType['vo2_max']?.value ?? null,
    activeMinutes:       byType['active_minutes']?.value ?? null,
    inactiveMinutes:     byType['inactive_time']?.value ?? null,
    morningAlertnessMin: byType['morning_alertness']?.value ?? null,
    morningAlertnessStatus: byType['morning_alertness']?.status ?? null,
    metabolicScore:      byType['metabolic_score']?.value ?? null,
    movements:           byType['movements']?.value ?? null,
    weeklyActiveMinutes: byType['weekly_active_minutes']?.value ?? null,
    bodyTempC:           S?.average_body_temperature?.celsius ?? null,
    ...stamp,
  };

  return { sleepSession, hrvReadings, dailyMetrics, tempReadingCount: Array.isArray(tempVals) ? tempVals.length : 0 };
}

// The secret has to exist for Life to deploy, so "none" stands for no ring.
const ringKey = (): string | null => {
  const key = process.env['ULTRAHUMAN_API_KEY']?.trim();
  return key && key !== 'none' ? key : null;
};
const NO_KEY = 'there is no Ultrahuman key. Store ULTRAHUMAN_API_KEY and deploy Life, or choose your phone in Signals → Sleep Quality';
const refusal = (status: number) => status === 401 || status === 403 ? `Ultrahuman refused the key (HTTP ${status}). Replace ULTRAHUMAN_API_KEY and deploy Life` : `Ultrahuman answered HTTP ${status}`;

/** One look at the ring, written down for the health page. With the phone as the sleep source and no key there is no ring to ask. */
export async function pollRing(dates: string[], opts: { lightOnly?: boolean } = {}): Promise<UltrahumanDayResult[]> {
  if (!ringKey() && await chosenSleepSource() !== 'ultrahuman') { await forgetPoll('ultrahuman'); return []; }
  // Switched off with `none`, and still the chosen source: worth saying, and no outage.
  if (process.env['ULTRAHUMAN_API_KEY']?.trim() === 'none') { await recordPoll('ultrahuman', 'empty', 0, NO_KEY, 2); return []; }
  const results: UltrahumanDayResult[] = [];
  let failed: string | null = null;
  for (const date of dates) {
    try {
      const day = await ingestUltrahumanDay(date, opts);
      results.push(day);
      // 404 is a day the ring has nothing for yet.
      if (!day.ok && day.status !== 404) { failed = day.error ?? 'no reason given'; logger.error('pollUltrahuman: day failed', { date, err: failed }); }
    } catch (err: any) { failed = String(err?.message ?? err); logger.error('pollUltrahuman: day failed', { date, err: err?.message }); }
  }
  await recordPoll('ultrahuman', failed ? 'error' : 'ok', results.length, failed ?? undefined, 2);
  return results;
}

export async function ingestUltrahumanDay(date: string, opts: { lightOnly?: boolean } = {}): Promise<UltrahumanDayResult> {
  const key = ringKey();
  if (!key) return { date, ok: false, hadSleep: false, hrvReadings: 0, sleepScore: null, error: NO_KEY };

  const fetched = await fetchUltrahumanDay(date, key);
  if ((fetched as any).__err) return { date, ok: false, status: (fetched as any).__err, hadSleep: false, hrvReadings: 0, sleepScore: null, error: refusal((fetched as any).__err) };

  const asOf = admin.firestore.Timestamp.now();
  const { sleepSession, hrvReadings, dailyMetrics } = mapUltrahumanDay(fetched as Record<string, any>, date, asOf);

  if (!opts.lightOnly) {
    await db.collection(RAW.rawUltrahumanDays).doc(date).set({ date, fetchedAt: asOf, byType: fetched });
  }

  if (sleepSession) {
    await saveNight('ultrahuman', date, sleepSession);
  }

  if (!opts.lightOnly) {
    const existing = await db.collection(RAW.hrvReadings)
      .where('adapterId', '==', 'ultrahuman').where('sessionDate', '==', date).get();
    let batch = db.batch(); let ops = 0;
    for (const d of existing.docs) { batch.delete(d.ref); if (++ops >= 450) { await batch.commit(); batch = db.batch(); ops = 0; } }
    for (const r of hrvReadings) { batch.set(db.collection(RAW.hrvReadings).doc(), r); if (++ops >= 450) { await batch.commit(); batch = db.batch(); ops = 0; } }
    if (ops > 0) await batch.commit();
  }

  const { steps: _uhSteps, stepsAtMs: _stepsAtMs, currentHeartRate: _uhChr, currentHeartRateAt: _uhChrAt, ...dailyMetricsNoSteps } = dailyMetrics;
  await db.collection(RAW.dailyMetrics).doc(date).set({ ...dailyMetricsNoSteps, sessionDate: date, date, updatedAt: asOf }, { merge: true });
  if (typeof dailyMetrics.steps === 'number') await recordSteps(date, 'ultrahuman_daily', dailyMetrics.steps, dailyMetrics.stepsAtMs ?? undefined, { refresh: false });
  if (typeof dailyMetrics.currentHeartRate === 'number') {
    await recordCurrentHr(date, 'ultrahuman', dailyMetrics.currentHeartRate,
      typeof dailyMetrics.currentHeartRateAt === 'number' ? dailyMetrics.currentHeartRateAt * 1000 : undefined, { refresh: false });
  }

  await refreshDay(date);

  const result: UltrahumanDayResult = {
    date, ok: true, hadSleep: !!sleepSession, hrvReadings: hrvReadings.length,
    sleepScore: sleepSession?.sleepScore ?? null,
    morningAlertnessStatus: dailyMetrics.morningAlertnessStatus ?? null,
  };
  logger.info('ultrahuman: ingested day', result);
  return result;
}

export async function backfillUltrahuman(startDate: string, endDate: string): Promise<UltrahumanDayResult[]> {
  const out: UltrahumanDayResult[] = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (d.getTime() <= end.getTime()) {
    const iso = d.toISOString().slice(0, 10);
    out.push(await ingestUltrahumanDay(iso));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
