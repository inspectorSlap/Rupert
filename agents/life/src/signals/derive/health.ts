import type { SignalOutputs, NightlyHrv } from '../value';

type Doc = Record<string, any>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const isoOf = (ts: any): string | null => (ts?.toDate ? ts.toDate().toISOString() : null);

export function deriveSleep(doc: Doc): SignalOutputs['sleep'] {
  const { createdAt: _c, updatedAt: _u, ...rest } = doc;
  return { ...rest, sessionDate: String(doc.sessionDate ?? doc.dataDate), hoursEdited: sleepHoursEdited(doc) };
}

const hasSeconds = (iso: unknown): boolean => {
  const m = typeof iso === 'string' ? /T\d{2}:\d{2}:(\d{2})/.exec(iso) : null;
  return !!m && m[1] !== '00';
};

export function sleepHoursEdited(doc: Doc): SignalOutputs['sleep']['hoursEdited'] {
  const start = str(doc.startTime), end = str(doc.endTime);
  if (doc.source !== 'ultrahuman' || !start || !end) return null;
  const startEdited = hasSeconds(start), endEdited = hasSeconds(end);
  if (!startEdited && !endEdited) return null;
  const copies: { startTime?: unknown; endTime?: unknown }[] = Array.isArray(doc.healthConnectSessions) ? doc.healthConnectSessions : [];
  const ring = copies.find(c => {
    const s = str(c.startTime), e = str(c.endTime);
    if (!s || !e || hasSeconds(s) || hasSeconds(e)) return false;
    const overlaps = Date.parse(s) < Date.parse(end) && Date.parse(e) > Date.parse(start);
    return overlaps && ((startEdited && s !== start) || (endEdited && e !== end));
  });
  return { start: startEdited, end: endEdited, ringDetected: ring ? { startTime: String(ring.startTime), endTime: String(ring.endTime) } : null };
}

export function deriveSteps(date: string, doc: Doc): SignalOutputs['steps'] {
  const bySource = (doc.stepsBySource ?? {}) as SignalOutputs['steps']['stepsBySource'];
  const ranked = Object.entries(bySource).sort((a, b) => ((b[1].value ?? 0) - (a[1].value ?? 0)) || ((b[1].asOf?.toMillis?.() ?? 0) - (a[1].asOf?.toMillis?.() ?? 0)));
  return {
    date,
    steps: ranked[0] && typeof ranked[0][1].value === 'number' ? ranked[0][1].value : num(doc.steps),
    stepsBySource: bySource,
    winner: ranked[0]?.[0] ?? null,
    winnerAsOf: ranked[0] ? isoOf(ranked[0][1].asOf) : null,
  };
}

export function deriveHeartRate(date: string, doc: Doc): SignalOutputs['heart-rate'] {
  return {
    date,
    restingHeartRate: num(doc.restingHeartRate),
    currentHeartRate: num(doc.currentHeartRate),
    currentHeartRateAt: num(doc.currentHeartRateAt),
    currentHrBySource: (doc.currentHrBySource ?? {}) as SignalOutputs['heart-rate']['currentHrBySource'],
  };
}

export function deriveRecovery(date: string, doc: Doc): SignalOutputs['recovery'] {
  return {
    date,
    recoveryIndex: num(doc.recoveryIndex), movementIndex: num(doc.movementIndex), vo2Max: num(doc.vo2Max),
    bodyTempC: num(doc.bodyTempC), morningAlertnessStatus: str(doc.morningAlertnessStatus),
    morningAlertnessMin: num(doc.morningAlertnessMin), activeMinutes: num(doc.activeMinutes),
    inactiveMinutes: num(doc.inactiveMinutes), metabolicScore: num(doc.metabolicScore),
    activeCalories: num(doc.activeCalories),
    movements: num(doc.movements), weeklyActiveMinutes: num(doc.weeklyActiveMinutes),
  };
}

const _meanRounded = (vals: number[]): number | null =>
  vals.length ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length) : null;

export function computeNightlyHrv(
  latest: { avgSleepHrv?: number; date?: string } | null,
  recent: { avgSleepHrv?: number; date?: string }[],
): NightlyHrv {
  const nightlyHrvMs = typeof latest?.avgSleepHrv === 'number' ? latest.avgSleepHrv : null;
  const dataDate = latest?.date ?? null;

  const anchorMs = dataDate ? Date.parse(`${dataDate}T00:00:00Z`) : NaN;
  const numericRecent = (recent ?? []).filter((d): d is { avgSleepHrv: number; date?: string } => typeof d?.avgSleepHrv === 'number');
  const canWindow = !isNaN(anchorMs) && numericRecent.some(d => !!d.date);
  const priorInWindow = (days: number): number[] => {
    if (!canWindow) return numericRecent.map(d => d.avgSleepHrv);
    const cutoff = anchorMs - days * 86_400_000;
    return numericRecent
      .filter(d => { const t = d.date ? Date.parse(`${d.date}T00:00:00Z`) : NaN; return !isNaN(t) && t < anchorMs && t >= cutoff; })
      .map(d => d.avgSleepHrv);
  };

  const sevenDayBaselineMs  = _meanRounded(priorInWindow(7));
  const thirtyDayBaselineMs = _meanRounded(priorInWindow(30));
  const deltaPct = (nightlyHrvMs != null && sevenDayBaselineMs && sevenDayBaselineMs > 0)
    ? Math.round(((nightlyHrvMs - sevenDayBaselineMs) / sevenDayBaselineMs) * 100)
    : null;
  const weekVsMonthPct = (sevenDayBaselineMs != null && thirtyDayBaselineMs && thirtyDayBaselineMs > 0)
    ? Math.round(((sevenDayBaselineMs - thirtyDayBaselineMs) / thirtyDayBaselineMs) * 100)
    : null;
  return { nightlyHrvMs, sevenDayBaselineMs, deltaPct, thirtyDayBaselineMs, weekVsMonthPct, dataDate };
}

export function computeHrvStats(readings: any[]): { morningBaseline: number | null; avg: number | null } {
  if (!readings?.length) return { morningBaseline: null, avg: null };
  const sorted = [...readings].sort((a, b) => {
    const aTime = a.timestamp?.toMillis?.() ?? new Date(a.timestamp).getTime();
    const bTime = b.timestamp?.toMillis?.() ?? new Date(b.timestamp).getTime();
    return aTime - bTime;
  });
  const morningBaseline = sorted[0]?.rmssd ?? null;
  const rmssdValues     = sorted.map(r => r.rmssd).filter((v): v is number => typeof v === 'number');
  const avg             = rmssdValues.length > 0
    ? Math.round(rmssdValues.reduce((s, v) => s + v, 0) / rmssdValues.length)
    : null;
  return { morningBaseline, avg };
}

export function deriveHrv(date: string, doc: Doc, recent: Doc[], spots: Doc[] = []): SignalOutputs['hrv'] {
  return {
    ...computeNightlyHrv({ avgSleepHrv: doc.avgSleepHrv, date }, recent),
    hrvAvg: num(doc.hrvAvg),
    intradaySpotAvgMs: computeHrvStats(spots).avg,
  };
}

export function deriveBody(latest: Doc, previous: Doc | null): SignalOutputs['body'] {
  const w = num(latest.weight_lb), pw = previous ? num(previous.weight_lb) : null;
  return {
    date: String(latest.date),
    weight_lb: w, weight_kg: num(latest.weight_kg), body_fat: num(latest.body_fat),
    source: str(latest.source),
    deltaLb: w != null && pw != null ? Math.round((w - pw) * 10) / 10 : null,
    previousDate: previous ? String(previous.date) : null,
  };
}

export const DAILY_BOOKKEEPING_FIELDS = ['date', 'sessionDate', 'dataDate', 'source', 'asOf', 'updatedAt', 'createdAt'] as const;
