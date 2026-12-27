import { settings } from '../profile/settings';
import { db } from '../firestore/admin';
import { activeAlerts } from '../environment/adapters/openweather';
import { COL } from '../firestore/collections';
import { SignalReader } from '../signals/reader';
import { placeLabel } from '../location/stop-identity';
import { computeNotability, type MetricFlag } from '../brain/notability';
import { buildDayContext, type DayContext } from '../brain/day-context';
import { getOperatorProfile, type OperatorProfile } from '../profile/operator';
import { freshAnalysisResults, runScheduledAnalyses } from '../analysis/runner';
import type { LifeEvent } from '../signals/value';
import { getPendingBriefingItems } from '../firestore/db';
import { startOfDay } from '../utils/date';
import { evaluateBriefFreshness, etDate } from '../brain/freshness';
import { humanCalendarTitle } from '../otto/person-title';
import { summarizeRecentVisits, RECENT_LOOKBACK_DAYS, type RecentStop, type RecentVisits } from './recent-visits';
import { getLocationSettings } from '../location/settings';
import { readHouseholdForBrief, type HouseholdForBrief } from '../household/read';
import { pastClasses, type HouseholdDayRecord, type HouseholdNote, type PastClass } from '../household/brief-block';

const TZ = settings.static.timezone;

export const HRV_CLEAN_FROM = settings.cleanStart;
export const addDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const etTime = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });

export const weekdayLabel = (date: string): string => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));

export interface RuleView { id: string; dataPoint: string; fireWhen: string; fireValue: unknown; clearWhen: string | null; clearValue: unknown; state: string; since: string | null; tier: number | null }
export interface ScriptView { script: string; signal: string; rules: RuleView[]; values: Record<string, unknown>; config: Record<string, unknown>; health: { ok: boolean; lastError: string | null } | null }
export interface CalEvent { title: string; when: string; start: string | null; allDay: boolean }

export interface Gathered {
  date: string;

  dateLabel?: string;
  yesterdayLabel?: string;
  asOf: string;
  sleep: {
    score: number | null; totalMinutes: number | null; deepMinutes: number | null; remMinutes: number | null; efficiencyPct: number | null;
    restlessness: number | null; scoreTrend: unknown; contributors: string[]; startTime: string | null; endTime: string | null;
    wakeConfirmedEnd: string | null; hasStages: boolean;

    hoursEdited: { start: boolean; end: boolean; ringDetected: { startTime: string; endTime: string } | null } | null;
  } | null;

  hrv: { lastNights: { date: string; ms: number | null }[]; sevenDayAvgMs: number | null; thirtyDayAvgMs: number | null; weekVsMonthPct: number | null; dataDate: string | null } | null;
  heart: { restingHr: number | null; currentHr: number | null; currentHrAt: string | null } | null;
  recovery: { morningAlertnessStatus: string | null; recoveryIndex: number | null } | null;
  steps: { yesterday: { date: string; steps: number | null; source: string | null } | null; today: { steps: number | null; source: string | null } | null };
  body: { date: string; dateLabel: string | null; weightLb: number | null; bodyFatPct: number | null; changeLb: number | null; previousDate: string | null } | null;

  scripts: ScriptView[];
  notability: MetricFlag[];
  weather: {
    now: { tempF: number | null; conditions: string | null; humidity: number | null; readingAt: string | null } | null;
    today: { highF: number | null; lowF: number | null; uv: number | null } | null;
    hourly: { at: string | null; when: string; chanceOfRainPct: number; sky: string | null; tempF: number | null; rainMm: number | null }[];
    rain: { intensityTier: number | null; nowMmH: number | null; next3hMm: number | null; next6hMm: number | null };
    floodAlertTier: number;

    ruleAlert: { summary: string | null; flood: string | null; scope: string | null };
    alerts: { event: string; scope: string | null; detail: string | null }[];
    location: { source: string | null; ageMin: number | null };
  } | null;
  calendar: { today: CalEvent[]; tomorrow: CalEvent[] } | null;

  household: { ottoInUse: boolean; today: HouseholdDayRecord | null; tomorrow: HouseholdDayRecord | null; past: PastClass[]; pastShown: boolean; notes: HouseholdNote[] } | null;
  work: DayContext['work'];
  workload: DayContext['workload'];
  claudePlan: DayContext['claudePlan'];

  recentVisits: RecentVisits | null;
  location: { current: Record<string, unknown> | null; yesterdayStops: { place: string | null; confirmed: boolean; arrived: string; left: string | null; dwellMin: number | null }[] } | null;
  profile: OperatorProfile | null;
  lifeEvents: LifeEvent[];

  recentQuestions: { date: string; id: string; text: string; answer: string | null }[];
  analysis: { scriptId: string; summary: string; findings: { strength: string; text: string }[] }[];

  solar: { firing: { rule: string; since: string | null }[]; firedLast12h: { rule: string; at: string }[] } | null;
  feeds: { adapterId: string; status: string; error: string | null; at: string | null }[];

  overnight: { items: { id: string; category: string; message: string; at: string }[]; clearIds: string[] };
  errors: { input: string; error: string }[];
}

export async function hrvLastNights(date: string, n = 3): Promise<{ date: string; ms: number | null }[]> {
  const rows = await SignalReader.recent('hrv', n, { onOrBefore: date });
  return rows.filter(r => r.key >= HRV_CLEAN_FROM).map(r => ({ date: r.value.dataDate ?? r.key, ms: r.value.nightlyHrvMs ?? null }));
}

function calEvents(events: any[], day: string): CalEvent[] {
  return events
    .filter(e => e?.start && (e.isAllDay ? String(e.start).slice(0, 10) === day : etDay(e.start) === day))
    .sort((a, b) => String(a.start).localeCompare(String(b.start)))
    .map(e => ({ title: humanCalendarTitle(String(e.title ?? '(untitled)')).slice(0, 80), allDay: !!e.isAllDay, start: e.isAllDay ? null : String(e.start),
      when: e.isAllDay ? 'all day' : `${etTime(e.start)}${e.end ? '–' + etTime(e.end) : ''}` }));
}

async function activeScripts(): Promise<ScriptView[]> {
  const [scripts, signals] = await Promise.all([db.collection(COL.scripts).where('enabled', '==', true).get(), db.collection(COL.signals).get()]);
  const active = new Map(signals.docs.filter(d => d.get('status') === 'active').map(d => [d.id, String(d.get('name') ?? d.id)]));
  return scripts.docs.filter(s => active.has(s.get('ownerId'))).map(s => {
    const state = s.get('currentState') ?? {}, h = s.get('health');
    return {
      script: String(s.get('functionName')), signal: active.get(s.get('ownerId'))!,
      rules: (s.get('thresholds') ?? []).map((r: any) => ({
        id: r.id, dataPoint: r.dataPoint, fireWhen: r.fireWhen, fireValue: r.fireValue, clearWhen: r.clearWhen ?? null, clearValue: r.clearValue ?? null,
        state: String(state?.[r.id]?.state ?? 'armed'), since: state?.[r.id]?.enteredAt?.toDate?.()?.toISOString?.() ?? null, tier: typeof r.tier === 'number' ? r.tier : null,
      })),
      values: s.get('lastResult') ?? {}, config: s.get('config') ?? {},
      health: h ? { ok: h.ok !== false, lastError: h.lastError ?? null } : null,
    };
  });
}

async function weatherNow(scripts: ScriptView[]): Promise<Gathered['weather']> {
  const w = await SignalReader.current('weather');
  if (!w) return null;
  const m: any = w.value.metadata ?? {};
  const d0: any = Array.isArray(m.dailyForecast) ? m.dailyForecast[0] : null;
  const check = scripts.find(s => s.script === 'weather-check')?.values ?? {};
  const alerts: any[] = activeAlerts(Array.isArray(m.alerts) ? m.alerts : [], Math.floor(Date.now() / 1000));
  return {
    now: { tempF: typeof w.value.value === 'number' ? Math.round(w.value.value) : null, conditions: m.description ?? null, humidity: m.humidity ?? null, readingAt: w.value.readingAt },
    today: d0 ? { highF: typeof d0.tempMax === 'number' ? Math.round(d0.tempMax) : null, lowF: typeof d0.tempMin === 'number' ? Math.round(d0.tempMin) : null, uv: d0.uvi ?? null } : null,
    hourly: (Array.isArray(m.hourlyForecast) ? m.hourlyForecast : []).map((h: any) => ({
      at: typeof h.dt === 'number' ? new Date(h.dt * 1000).toISOString() : null,
      when: typeof h.dt === 'number' ? new Date(h.dt * 1000).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric' }) : String(h.timeET ?? ''),
      chanceOfRainPct: Math.round((h.precipProbability ?? 0) * 100), sky: h.description ?? null,
      tempF: typeof h.temp === 'number' ? Math.round(h.temp) : null, rainMm: typeof h.precipAmountMm === 'number' ? h.precipAmountMm : null })),
    rain: { intensityTier: (check.rainIntensity as number) ?? null, nowMmH: (check.rainNowMmH as number) ?? null, next3hMm: (check.rain3hMm as number) ?? null, next6hMm: (check.rain6hMm as number) ?? null },
    floodAlertTier: Number(check.floodAlertTier ?? 0),
    ruleAlert: { summary: (check.alertSummary as string) ?? null, flood: (check.floodAlerts as string) ?? null, scope: (check.alertScope as string) ?? null },
    alerts: alerts.map(a => ({ event: String(a.event ?? ''), scope: a.scope ?? null, detail: a.description ? String(a.description).slice(0, 400) : null })),
    location: { source: m.locationSource ?? null, ageMin: m.locationAgeMin ?? null },
  };
}

async function overnightItems(): Promise<Gathered['overnight']> {
  const pending = await getPendingBriefingItems();
  if (!pending.length) return { items: [], clearIds: [] };
  const nowIso = new Date().toISOString();
  const items = pending.map(i => ({ id: i.id, category: i.category, message: i.message,
    createdAt: i.createdAt?.toDate?.().toISOString() ?? new Date(i.createdAt as any).toISOString(), provenance: i.provenance }));
  const report = evaluateBriefFreshness(items, { nowIso, todayEt: etDate(nowIso), latestSleepSessionDate: await SignalReader.latestEndedSleepDate() });
  return { items: report.delivered.map(i => ({ id: i.id, category: i.category, message: i.message, at: i.createdAt })), clearIds: items.map(i => i.id) };
}

async function recentQuestions(date: string): Promise<Gathered['recentQuestions']> {
  const snap = await db.collection(COL.morningBrief).where('date', '>=', addDays(date, -7)).where('date', '<', date).get();
  return snap.docs.flatMap(d => ((d.get('meta.questions') ?? []) as any[])
    .filter(q => q?.text).map(q => ({ date: d.id, id: String(q.id), text: String(q.text), answer: q.answeredAt ? String(q.answer ?? '(answered in chat)') : null })));
}

async function solarState(): Promise<Gathered['solar']> {
  const s = await SignalReader.current('solar');
  if (!s) return null;
  const end = new Date(), start = new Date(end.getTime() - 12 * 3600_000);
  const events = await SignalReader.thresholdEvents('solar', { start, end }).catch(() => []);
  const names = new Map(s.value.rules.map(r => [r.ruleId, r.name]));
  return {
    firing: s.value.rules.filter(r => r.state === 'firing').map(r => ({ rule: r.name, since: r.since })),
    firedLast12h: events.filter((e: any) => e.kind === 'transition' && e.to === 'firing')
      .map((e: any) => ({ rule: names.get(e.ruleId) ?? e.ruleId, at: e.at })),
  };
}

export async function gather(date: string, opts: { runWakeAnalyses?: boolean } = {}): Promise<Gathered> {
  const errors: Gathered['errors'] = [];
  const safe = async <T>(input: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await fn(); } catch (e: any) { errors.push({ input, error: String(e?.message ?? e).slice(0, 300) }); return fallback; }
  };
  const yday = addDays(date, -1);

  const profile = await safe('profile', getOperatorProfile, null as OperatorProfile | null);
  const analysesRun = opts.runWakeAnalyses ? safe('analysis (run)', () => runScheduledAnalyses('wake').then(() => true), false) : Promise.resolve(false);
  const scripts = await safe('threshold rules', activeScripts, [] as ScriptView[]);

  const [sleepV, lastNights, hrvV, hrV, recV, stepsY, stepsT, bodyV, flags, weather, calV, day, loc, lifeV, questions, solar, feeds, house] = await Promise.all([
    safe('sleep', () => SignalReader.day('sleep', date), null),
    safe('HRV last 3 nights', () => hrvLastNights(date, 3), [] as { date: string; ms: number | null }[]),
    safe('HRV averages', () => SignalReader.day('hrv', date), null),
    safe('heart rate', () => SignalReader.day('heart-rate', date), null),
    safe('recovery', () => SignalReader.day('recovery', date), null),
    safe('steps (yesterday)', () => SignalReader.day('steps', yday), null),
    safe('steps (today)', () => SignalReader.day('steps', date), null),
    safe('body', () => SignalReader.current('body'), null),
    safe('notability', () => computeNotability(date, profile?.communication.knownBeforeBrief ?? []), [] as MetricFlag[]),
    safe('weather', () => weatherNow(scripts), null),
    safe('calendar', () => SignalReader.current('calendar'), null),
    safe('day context', () => buildDayContext(date), null as DayContext | null),
    safe('location', async () => (await getLocationSettings()).placesInBrief ? SignalReader.locationWindow(new Date(startOfDay(addDays(date, 1 - RECENT_LOOKBACK_DAYS))).toISOString(), 2000) : null, null),
    safe('life events', () => SignalReader.current('life-events'), null),
    safe('recent questions', () => recentQuestions(date), [] as Gathered['recentQuestions']),
    safe('solar', () => solarState(), null),
    safe('feed health', () => SignalReader.feedHealth(), [] as Awaited<ReturnType<typeof SignalReader.feedHealth>>),
    safe(`${settings.childName}'s day`, () => readHouseholdForBrief(date), null as HouseholdForBrief | null),
  ]);
  for (const e of house?.readErrors ?? []) errors.push({ input: `${settings.childName}'s day`, error: e });
  const overnight = await safe('overnight insights', overnightItems, { items: [], clearIds: [] } as Gathered['overnight']);
  await analysesRun;
  const analysis = await safe('analysis', () => freshAnalysisResults(), [] as Awaited<ReturnType<typeof freshAnalysisResults>>);

  const s: any = sleepV?.value ?? null;
  const h = hrvV?.value ?? null;
  const events = (calV?.value.events ?? []) as any[];
  return {
    date, dateLabel: weekdayLabel(date), yesterdayLabel: weekdayLabel(yday), asOf: new Date().toISOString(),
    sleep: s ? {
      score: s.sleepScore ?? null, totalMinutes: s.totalDurationMinutes ?? null, deepMinutes: s.deepMinutes ?? null, remMinutes: s.remMinutes ?? null,
      efficiencyPct: s.efficiencyPct ?? null, restlessness: s.tossTurns ?? null, scoreTrend: s.scoreTrend ?? null,
      contributors: (s.scoreContributors ?? []).map((c: any) => `${c.title}: ${c.state}`), startTime: s.startTime ?? null, endTime: s.endTime ?? null,
      wakeConfirmedEnd: s.wakeConfirmedEnd ?? null, hasStages: Array.isArray(s.stages) && s.stages.length > 0,
      hoursEdited: s.hoursEdited ?? null,
    } : null,
    hrv: (h || lastNights.length) ? { lastNights, sevenDayAvgMs: h?.sevenDayBaselineMs ?? null, thirtyDayAvgMs: h?.thirtyDayBaselineMs ?? null, weekVsMonthPct: h?.weekVsMonthPct ?? null, dataDate: h?.dataDate ?? null } : null,
    heart: hrV ? { restingHr: hrV.value.restingHeartRate, currentHr: hrV.value.currentHeartRate,
      currentHrAt: hrV.value.currentHeartRateAt ? new Date(hrV.value.currentHeartRateAt * 1000).toISOString() : null } : null,
    recovery: recV ? { morningAlertnessStatus: recV.value.morningAlertnessStatus, recoveryIndex: recV.value.recoveryIndex } : null,
    steps: {
      yesterday: stepsY ? { date: yday, steps: stepsY.value.steps, source: stepsY.value.winner } : null,
      today: stepsT ? { steps: stepsT.value.steps, source: stepsT.value.winner } : null,
    },
    body: bodyV ? { date: bodyV.value.date, dateLabel: bodyV.value.date ? weekdayLabel(bodyV.value.date) : null, weightLb: bodyV.value.weight_lb, bodyFatPct: bodyV.value.body_fat, changeLb: bodyV.value.deltaLb, previousDate: bodyV.value.previousDate } : null,
    scripts,
    notability: flags,
    weather,
    calendar: calV ? { today: calEvents(events, date), tomorrow: calEvents(events, addDays(date, 1)) } : null,
    household: house ? {
      ottoInUse: house.ottoInUse, today: house.today, tomorrow: house.tomorrow, notes: house.notes, pastShown: !!loc,
      past: loc ? pastClasses(date, house.today?.child ?? null, house.tomorrow?.child ?? null, house.history, loc.value.stops as any[]) : [],
    } : null,
    work: day?.work ?? null, workload: day?.workload ?? null, claudePlan: day?.claudePlan ?? null,
    location: loc ? {
      current: loc.value.device ?? null,
      yesterdayStops: loc.value.stops.filter((x: any) => x.date === yday || String(x.arrivedAt ?? '').slice(0, 10) === yday)
        .map((x: any) => ({ place: placeLabel(x), confirmed: x.placeSource === 'confirmed', arrived: String(x.arrivedAt), left: x.leftAt ?? null, dwellMin: x.signal?.dwellMin ?? null }))
        .sort((a: any, b: any) => a.arrived.localeCompare(b.arrived)),
    } : null,
    recentVisits: loc ? summarizeRecentVisits(loc.value.stops as RecentStop[], date) : null,
    profile,
    lifeEvents: lifeV?.value.events ?? [],
    recentQuestions: questions,
    analysis: analysis.map(r => ({ scriptId: r.scriptId, summary: r.summary, findings: r.findings.map(f => ({ strength: f.strength, text: f.text })) })),
    solar,
    feeds: feeds.map(f => ({ adapterId: f.adapterId, status: f.status, error: f.error, at: f.at })),
    overnight,
    errors,
  };
}
