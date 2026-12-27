import { db, admin } from '../firestore/admin';
import { COL, SUB } from '../firestore/collections';
import { RAW, RAW_SUB } from './raw-collections';
import { SIGNALS, DAILY_IDS, type DailyId } from './registry';
import type { DailyOutputs } from './value';
import { etDayBounds, etDateOf, dailyWork, dailyWeather, dailySolar, dailyCalendar, dailyPrinter, dailyAiUsage, dailyWorkload } from './derive/daily';
import { summarizeNightFromEvents } from '../research/solar-overnight';
import type { ThresholdRule } from '../scripts/types';

const ENTRY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

let workCoverageFrom: string | null | undefined;
async function workArchiveStart(): Promise<string | null> {
  if (workCoverageFrom !== undefined) return workCoverageFrom;
  const s = await db.collection(RAW.githubCommits).orderBy('workDay', 'asc').limit(1).get();
  return (workCoverageFrom = s.empty ? null : String(s.docs[0].get('workDay')));
}

export async function publishDailyOutput<Id extends DailyId>(signal: Id, date: string, value: DailyOutputs[Id], source: string): Promise<void> {
  const clean = JSON.parse(JSON.stringify(value));
  await db.collection(COL.signalOutputs).doc(signal).collection(SUB.daily).doc(date).set({
    key: date, value: clean,
    provenance: { signal, kind: SIGNALS[signal].kind, source, raw: SIGNALS[signal].raw, derivedAt: new Date().toISOString() },
    updatedAt: admin.firestore.Timestamp.now(),
  });
}

async function adapterValues(adapterId: string, start: Date, end: Date): Promise<{ value: number; metadata?: Record<string, any>; landedAt: string }[]> {
  const s = await db.collection(RAW.environmentReadings).where('adapterId', '==', adapterId)
    .where('timestamp', '>=', start).where('timestamp', '<', end).get();
  return s.docs.map(d => ({ value: Number(d.get('value')), metadata: d.get('metadata') ?? undefined, landedAt: d.createTime.toDate().toISOString() }));
}

function lastKpForecast(kp: { metadata?: Record<string, any>; landedAt: string }[]): { issuedAt: string; slots: { time: string; kp: number }[] } | null {
  const last = [...kp].filter(r => Array.isArray(r.metadata?.forecast72h) && r.metadata!.forecast72h.length)
    .sort((a, b) => a.landedAt.localeCompare(b.landedAt)).pop();
  return last ? { issuedAt: last.landedAt, slots: last.metadata!.forecast72h.map((f: any) => ({ time: String(f.time), kp: Number(f.kp) })) } : null;
}

async function solarScript(): Promise<{ id: string; rules: ThresholdRule[] } | null> {
  const s = await db.collection(COL.scripts).where('functionName', '==', 'solar-storm').limit(1).get();
  return s.empty ? null : { id: s.docs[0].id, rules: s.docs[0].get('thresholds') ?? [] };
}

async function solarRuleDay(scriptId: string, rules: ThresholdRule[], start: Date, end: Date) {
  const first = await db.collection(COL.signalThresholdEvents).where('scriptId', '==', scriptId)
    .orderBy('at', 'asc').limit(1).get();
  const firstAt: Date | undefined = first.docs[0]?.get('at')?.toDate?.();
  if (!firstAt || firstAt.getTime() > start.getTime()) return null;
  const snap = await db.collection(COL.signalThresholdEvents)
    .where('scriptId', '==', scriptId).where('kind', '==', 'transition')
    .where('at', '>=', new Date(start.getTime() - ENTRY_LOOKBACK_MS)).where('at', '<=', end).get();
  const transitions = snap.docs.map(d => ({ at: d.get('at').toDate().toISOString(), ruleId: d.get('ruleId') as string, kind: 'transition' as const, from: d.get('from'), to: d.get('to') }));
  const nights = summarizeNightFromEvents({ transitions, rules, windowStart: start, windowEnd: end });
  return Object.fromEntries(Object.entries(nights).map(([id, n]) => [id, { firingMinutes: n.firingMinutes, fires: n.fires }]));
}

export async function deriveDaily<Id extends DailyId>(signal: Id, date: string): Promise<DailyOutputs[Id] | null> {
  const bounds = etDayBounds(date);
  const start = bounds.start;
  const end = new Date(Math.min(bounds.end.getTime(), Date.now()));
  if (end <= start) return null;
  switch (signal as DailyId) {
    case 'work-activity': {
      const from = await workArchiveStart();
      if (!from || date < from) return null;
      const s = await db.collection(RAW.githubCommits).where('workDay', '==', date).get();
      return dailyWork(s.docs.map(d => ({ at: d.get('at'), repo: d.get('repo'), account: d.get('account') })), date) as DailyOutputs[Id];
    }
    case 'weather': {
      const r = await adapterValues('openweather', start, end);
      return (r.length ? dailyWeather(r) : null) as DailyOutputs[Id] | null;
    }
    case 'solar': {
      const [kp, bz, wind, script] = await Promise.all([
        adapterValues('noaa-kp', start, end), adapterValues('noaa-bz', start, end), adapterValues('solar-wind', start, end), solarScript(),
      ]);
      if (!kp.length && !bz.length && !wind.length) return null;
      const rules = script?.rules ?? [];
      const bzRules = rules.filter(r => r.dataPoint === 'bz' && typeof r.fireValue === 'number').map(r => ({ id: r.id, fireValue: r.fireValue as number }));
      const ruleNights = script ? await solarRuleDay(script.id, rules, start, end) : null;
      return dailySolar({ kp: kp.map(x => x.value), bz: bz.map(x => x.value), wind: wind.map(x => x.value), bzRules, ruleNights, kpForecast: lastKpForecast(kp) }) as DailyOutputs[Id];
    }
    case 'calendar': {
      if (date < etDateOf(Date.now())) return null;
      const doc = await db.collection(RAW.calendarCache).doc('personal').get();
      return (doc.exists ? dailyCalendar(doc.get('events') ?? [], date, new Date().toISOString()) : null) as DailyOutputs[Id] | null;
    }
    case 'printer': {
      const s = await db.collection(RAW.printJobs).where('finishedAt', '>=', start).where('finishedAt', '<', end).get();
      return dailyPrinter(s.docs.map(d => d.data())) as DailyOutputs[Id];
    }
    case 'ai-usage': {
      const s = await db.collection(RAW.aiUsageSnapshots).where('capturedAt', '>=', start.toISOString()).where('capturedAt', '<', end.toISOString()).get();
      return (s.empty ? null : dailyAiUsage(s.docs.map(d => d.data()))) as DailyOutputs[Id] | null;
    }
    case 'life-events': {
      const s = await db.collection(RAW.lifeEventsLog).where('start', '<=', date).get();
      const today = etDateOf(Date.now());
      const events = s.docs.map(d => ({ id: d.id, ...(d.data() as any) }))
        .filter(e => !e.retractedAt && (e.end ?? today) >= date)
        .map(e => ({ id: e.id, kind: e.kind, label: e.label, severity: e.severity ?? null }));
      if (events.length) return { events } as DailyOutputs[Id];
      const prior = await db.collection(COL.signalOutputs).doc('life-events').collection(SUB.daily).doc(date).get();
      return (prior.exists ? { events: [] } : null) as DailyOutputs[Id] | null;
    }
    case 'workload': {
      const agents = await db.collection(RAW.agent_status).listDocuments();
      const byAgent: Record<string, Record<string, any>[]> = {};
      await Promise.all(agents.map(async a => {
        const s = await a.collection(RAW_SUB.snapshots).where('receivedAt', '>=', start.toISOString()).where('receivedAt', '<', end.toISOString()).get();
        if (!s.empty) byAgent[a.id] = s.docs.map(d => d.data());
      }));
      return (Object.keys(byAgent).length ? dailyWorkload(byAgent) : null) as DailyOutputs[Id] | null;
    }
  }
  return null;
}

export async function runDailyRollups(date: string, signals: readonly DailyId[] = DAILY_IDS, source = 'daily-rollup'): Promise<Record<string, 'published' | 'no data' | string>> {
  const out: Record<string, string> = {};
  for (const sig of signals) {
    try {
      const v = await deriveDaily(sig, date);
      if (v == null) { out[sig] = 'no data'; continue; }
      await publishDailyOutput(sig, date, v as any, source);
      out[sig] = 'published';
    } catch (e: any) {
      out[sig] = `error: ${(e?.message ?? String(e)).slice(0, 160)}`;
    }
  }
  return out;
}
