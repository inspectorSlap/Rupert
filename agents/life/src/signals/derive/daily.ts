import { settings } from '../../profile/settings';
import type { DailyOutputs } from '../value';
import { summarizeByDay, workspaceOf } from '../../environment/adapters/github';
import { kpForecastPeak } from '../solar-view';
import { startOfDay } from '../../utils/date';

export const TZ = settings.static.timezone;

const round = (x: number, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp;
const nums = (xs: unknown[]) => xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
const mean = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const max = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
const min = (xs: number[]) => (xs.length ? Math.min(...xs) : null);

export function etDateOf(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
}

export function etTimeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
}

export function etDayBounds(date: string): { start: Date; end: Date } {
  const next = new Date(`${date}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  return { start: new Date(startOfDay(date)), end: new Date(startOfDay(next.toISOString().slice(0, 10))) };
}

export function dailyWork(commits: { at: string; repo: string; account?: string }[], workDayKey: string): DailyOutputs['work-activity'] {
  const day = summarizeByDay(commits as any)[workDayKey];
  if (!day) {
    return { commits: 0, repos: 0, byWorkspace: {}, byRepo: {}, firstCommitLocal: null, lastCommitLocal: null,
      firstCommitAt: null, lastCommitAt: null, lastCommitMinute: null, lateNightCommits: 0 };
  }
  const byWorkspace: Record<string, number> = {};
  for (const [repo, n] of Object.entries(day.byRepo)) byWorkspace[workspaceOf(repo)] = (byWorkspace[workspaceOf(repo)] ?? 0) + n;
  const [h, m] = day.lastCommitLocal.split(':').map(Number);
  const afterMidnight = etDateOf(Date.parse(day.lastCommitAt)) !== workDayKey;
  return {
    commits: day.commits, repos: Object.keys(day.byRepo).length, byWorkspace, byRepo: day.byRepo,
    firstCommitLocal: day.firstCommitLocal, lastCommitLocal: day.lastCommitLocal,
    firstCommitAt: day.firstCommitAt, lastCommitAt: day.lastCommitAt,
    lastCommitMinute: h * 60 + m + (afterMidnight ? 1440 : 0),
    lateNightCommits: day.lateNightCommits,
  };
}

const WET = /rain|drizzle|thunder|snow|sleet|shower/i;
export function dailyWeather(readings: { value: number; metadata?: Record<string, any> }[]): DailyOutputs['weather'] {
  const md = readings.map(r => r.metadata ?? {});
  const temps = nums(readings.map(r => r.value));
  const pressure = nums(md.map(m => m.pressure));
  const sun = md.find(m => typeof m.sunrise === 'number' && typeof m.sunset === 'number');
  return {
    readings: readings.length,
    tempMinF: min(temps), tempMaxF: max(temps), tempMeanF: mean(temps),
    feelsLikeMeanF: mean(nums(md.map(m => m.feelsLike))),
    humidityMean: mean(nums(md.map(m => m.humidity))),
    pressureMeanHpa: mean(pressure),
    pressureRangeHpa: pressure.length ? round(max(pressure)! - min(pressure)!) : null,
    windMean: mean(nums(md.map(m => m.windSpeed))),
    uvMax: max(nums(md.map(m => m.uvIndex))),
    wetReadings: md.filter(m => WET.test(String(m.description ?? ''))).length,
    daylightMinutes: sun ? Math.round((sun.sunset - sun.sunrise) / 60) : null,
  };
}

export function dailySolar(input: {
  kp: number[]; bz: number[]; wind: number[];
  bzRules: { id: string; fireValue: number }[];

  ruleNights: Record<string, { firingMinutes: number; fires: number }> | null;

  kpForecast?: { issuedAt: string; slots: { time: string; kp: number }[] } | null;
}): DailyOutputs['solar'] {
  const { kp, bz, wind } = input;
  const fc = input.kpForecast ? kpForecastPeak(input.kpForecast.slots, input.kpForecast.issuedAt, 24) : null;
  const bzBelowShare: Record<string, number | null> = {};
  for (const r of input.bzRules) bzBelowShare[r.id] = bz.length ? round(bz.filter(v => v <= r.fireValue).length / bz.length, 3) : null;
  return {
    kpMax: max(kp), kpMean: mean(kp), bzMin: min(bz), bzMean: mean(bz), bzBelowShare,
    windMax: max(wind), windMean: mean(wind),
    samples: { kp: kp.length, bz: bz.length, wind: wind.length },
    ruleFiringMinutes: input.ruleNights ? Object.fromEntries(Object.entries(input.ruleNights).map(([id, n]) => [id, Math.round(n.firingMinutes)])) : null,
    ruleFires: input.ruleNights ? Object.fromEntries(Object.entries(input.ruleNights).map(([id, n]) => [id, n.fires])) : null,
    kpForecastPeak24h: fc,
    kpForecastIssuedAt: fc === null ? null : input.kpForecast!.issuedAt,
  };
}

export function dailyCalendar(events: { title?: string; start?: string; end?: string; isAllDay?: boolean }[], date: string, snapshotAt: string): DailyOutputs['calendar'] {
  const { start, end } = etDayBounds(date);
  const onDay = events.filter(e => {
    if (!e.start) return false;
    if (e.isAllDay) { const s0 = e.start.slice(0, 10), e0 = (e.end ?? '').slice(0, 10) || s0; return s0 <= date && (e0 > date || e0 === s0 && s0 === date); }
    const s = Date.parse(e.start), en = Date.parse(e.end ?? e.start);
    return s < end.getTime() && en > start.getTime();
  });
  const timed = onDay.filter(e => !e.isAllDay);
  const minutes = timed.reduce((a, e) => a + Math.max(0, (Math.min(Date.parse(e.end ?? e.start!), end.getTime()) - Math.max(Date.parse(e.start!), start.getTime())) / 60000), 0);
  const starts = timed.map(e => Date.parse(e.start!)).sort((a, b) => a - b);
  const ends = timed.map(e => Date.parse(e.end ?? e.start!)).sort((a, b) => a - b);
  return {
    events: onDay.length, timedEvents: timed.length, allDayEvents: onDay.length - timed.length,
    timedMinutes: Math.round(minutes),
    firstStartLocal: starts.length ? etTimeOf(starts[0]) : null,
    lastEndLocal: ends.length ? etTimeOf(ends[ends.length - 1]) : null,
    titles: onDay.map(e => String(e.title ?? '').slice(0, 80)).filter(Boolean),
    snapshotAt,
  };
}

export function dailyPrinter(jobs: { durationSecs?: number }[]): DailyOutputs['printer'] {
  return { prints: jobs.length, printMinutes: Math.round(jobs.reduce((a, j) => a + (Number(j.durationSecs) || 0), 0) / 60) };
}

export function dailyAiUsage(snaps: { windows?: { label?: string; percentUsed?: number }[]; extraUsage?: { spent?: number | null } | null }[]): DailyOutputs['ai-usage'] {
  const pct = (re: RegExp) => max(nums(snaps.flatMap(s => (s.windows ?? []).filter(w => re.test(String(w.label ?? ''))).map(w => w.percentUsed))));
  return {
    snapshots: snaps.length,
    weeklyPctMax: pct(/week/i),
    fiveHourPctMax: pct(/5.?h|five|session/i),
    extraSpentMax: max(nums(snaps.map(s => s.extraUsage?.spent))),
  };
}

export function dailyWorkload(byAgent: Record<string, Record<string, any>[]>): DailyOutputs['workload'] {
  const agents: DailyOutputs['workload']['agents'] = {};
  for (const [agent, snaps] of Object.entries(byAgent)) {
    if (!snaps.length) continue;
    const counts: Record<string, number> = {};
    for (const s of snaps) if (s.health) counts[s.health] = (counts[s.health] ?? 0) + 1;
    const health = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    agents[agent] = {
      snapshots: snaps.length, health,
      pendingMax: max(nums(snaps.map(s => s.pendingItemsCount))),
      escalationsMax: max(nums(snaps.map(s => s.recentEscalationCandidates))),
      qualityFailuresMax: max(nums(snaps.map(s => s.recentQualityFailures))),
    };
  }
  return { agents };
}
