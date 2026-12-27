import { settings } from '../profile/settings';
import { SignalReader } from '../signals/reader';
import { LATE_NIGHT, busyLevel } from '../environment/adapters/github';
import { humanCalendarTitle } from '../otto/person-title';
import { isJob, rollup } from '../swarm/health-parts';

const TZ = settings.static.timezone;
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const etTime = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });

export interface DayContext {
  date: string;
  calendar: { title: string; when: string; allDay: boolean }[] | null;
  work: {
    yesterday: string;
    commits: number;
    firstCommitLocal: string | null;
    lastCommitLocal: string | null;
    lateNightCommits: number;
    repos: number;
    lateNightDays7d: number;

    lastCommitToSleepMin: number | null;
    accounts: string[];

    busy: { level: string; median: number; p90: number; max: number; maxDay: string | null; days: number } | null;
    byWorkspace: Record<string, number>;
  } | null;
  workload: { health: string | null; pendingItems: number | null; escalations: number | null; qualityFailures: number | null;

    components: { id: string; category: string; status: string; detail: string }[] | null;

    workDay: unknown;

    attention: unknown } | null;

  claudePlan: { windows: { label: string; percentUsed: number; resetsAt: string | null; projectedAtReset: number | null }[]; extraUsage: string | null } | null;
}

const WINDOW_MS: Record<string, number> = { '5-hour': 5 * 3600_000, weekly: 7 * 86_400_000 };

export function projectAtReset(label: string, percentUsed: number, resetsAt: string | null, now = Date.now()): number | null {
  const span = /5-hour/i.test(label) ? WINDOW_MS['5-hour'] : /weekly/i.test(label) ? WINDOW_MS.weekly : null;
  if (!span || !resetsAt) return null;
  const elapsed = 1 - (Date.parse(resetsAt) - now) / span;
  if (!(elapsed > 0.1 && elapsed <= 1)) return null;
  return Math.round(percentUsed / elapsed);
}

export async function buildDayContext(date: string): Promise<DayContext> {
  const yesterday = addDays(date, -1);
  const [cal, work, load, sleep, ai] = await Promise.all([
    SignalReader.current('calendar').catch(() => null),
    SignalReader.current('work-activity').catch(() => null),
    SignalReader.current('workload').catch(() => null),
    SignalReader.day('sleep', date).catch(() => null),
    SignalReader.current('ai-usage').catch(() => null),
  ]);

  const calendar = cal ? (cal.value.events as any[])
    .filter(e => e?.start && (e.isAllDay ? String(e.start).slice(0, 10) === date : etDay(e.start) === date))
    .sort((a, b) => String(a.start).localeCompare(String(b.start)))
    .map(e => ({ title: humanCalendarTitle(String(e.title ?? '(untitled)')).slice(0, 80), allDay: !!e.isAllDay, when: e.isAllDay ? 'all day' : `${etTime(e.start)}${e.end ? '–' + etTime(e.end) : ''}` }))
    : null;

  let workCtx: DayContext['work'] = null;
  const m: any = work?.value.metadata;
  if (m?.byDay) {
    const d = m.byDay?.[yesterday];
    const onset = sleep?.value.startTime ? Date.parse(String(sleep.value.startTime)) : NaN;
    const gap = d?.lastCommitAt && Number.isFinite(onset) ? Math.round((onset - Date.parse(d.lastCommitAt)) / 60000) : null;
    workCtx = {
      yesterday,
      commits: d?.commits ?? 0,
      firstCommitLocal: d?.firstCommitLocal ?? null,
      lastCommitLocal: d?.lastCommitLocal ?? null,
      lateNightCommits: d?.lateNightCommits ?? 0,
      repos: d ? Object.keys(d.byRepo ?? {}).length : 0,
      lateNightDays7d: Number(m.lateNightDays7d ?? 0),
      lastCommitToSleepMin: gap,
      accounts: Array.isArray(m.accounts) ? m.accounts : [],
      busy: m.history?.busy ? { level: busyLevel(d?.commits ?? 0, m.history.busy), median: m.history.busy.median, p90: m.history.busy.p90,
        max: m.history.busy.max, maxDay: m.history.busy.maxDay ?? null, days: m.history.busy.days } : null,
      byWorkspace: d?.byAccount ?? {},
    };
  }

  const pm: any = load?.value.agents?.rupert_pm;
  // A scheduled job that broke is told by the swarm's own alarm, not weighed by the brain.
  const pmParts: any[] | null = Array.isArray(pm?.components) ? pm.components.filter((x: any) => !isJob({ id: String(x.id ?? '') })) : null;
  const workload = pm ? {
    health: pmParts?.length ? rollup(pmParts).health : pm.health ?? null,
    pendingItems: typeof pm.pendingItemsCount === 'number' ? pm.pendingItemsCount : null,
    escalations: typeof pm.recentEscalationCandidates === 'number' ? pm.recentEscalationCandidates : null,
    qualityFailures: typeof pm.recentQualityFailures === 'number' ? pm.recentQualityFailures : null,
    components: pmParts
      ? pmParts.map((x: any) => ({ id: String(x.id ?? ''), category: String(x.category ?? ''), status: String(x.status ?? ''), detail: String(x.detail ?? '') }))
      : null,
    workDay: pm.workDay ?? null,
    attention: pm.attention ?? null,
  } : null;

  const fresh = ai && Date.now() - Date.parse(ai.value.capturedAt) < 30 * 3600_000;
  const claudePlan = fresh ? {
    windows: ai!.value.windows.map(w => ({ ...w, projectedAtReset: projectAtReset(w.label, w.percentUsed, w.resetsAt) })),
    extraUsage: ai!.value.extraUsage?.enabled && ai!.value.extraUsage.spent != null
      ? `${ai!.value.extraUsage.currency ?? ''} ${ai!.value.extraUsage.spent}${ai!.value.extraUsage.monthlyLimit != null ? ` of ${ai!.value.extraUsage.monthlyLimit}` : ''} extra usage this month`.trim() : null,
  } : null;

  return { date, calendar, work: workCtx, workload, claudePlan };
}

export function formatDayContext(c: DayContext): string {
  const cal = c.calendar == null ? '- calendar: NO DATA (background, not an alert)'
    : c.calendar.length ? c.calendar.map(e => `- ${e.when}: ${e.title}`).join('\n') : '- nothing on the calendar today';
  const w = c.work;
  const work = w == null ? '- work activity: NO DATA (background, not an alert)'
    : w.commits === 0 ? `- ${w.yesterday}: no commits (accounts: ${w.accounts.join(', ') || 'none'})`
    : `- ${w.yesterday}: ${w.commits} commits across ${w.repos} repo(s)${Object.keys(w.byWorkspace).length ? ` (${Object.entries(w.byWorkspace).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}, ${w.firstCommitLocal}–${w.lastCommitLocal} local` +
      (w.busy ? ` — ${w.busy.level.toUpperCase()} vs ${settings.possessivePronoun} ${w.busy.days}-day baseline (median ${w.busy.median}/day, top-10% ≥${w.busy.p90}, peak ${w.busy.max} on ${w.busy.maxDay})` : '') +
      (w.lateNightCommits ? `; ${w.lateNightCommits} LATE-NIGHT commit(s) (${LATE_NIGHT.fromHour}:00–0${LATE_NIGHT.toHour - 1}:59)` : '') +
      (w.lastCommitToSleepMin != null ? `; last commit → sleep onset: ${w.lastCommitToSleepMin >= 0 ? w.lastCommitToSleepMin + ' min' : 'AFTER lights-out'}` : '') +
      `\n- late-night work days in the last 7: ${w.lateNightDays7d}`;
  const l = c.workload;
  const degraded = (l?.components ?? []).filter(x => x.status !== 'green');
  const load = l == null ? '- PM workload: NO DATA (background, not an alert)'
    : `- PM agent: health ${l.health ?? 'n/a'}, ${l.pendingItems ?? 'n/a'} pending item(s), ${l.escalations ?? 'n/a'} escalation candidate(s)`
      + (l.components == null ? ''
         : degraded.length === 0
           ? `\n- PM health: all ${l.components.length} components green (connections, keys, services)`
           : `\n- PM health: ${degraded.length} NOT green — ${degraded.map(x => `${x.id}=${x.status} (${x.detail})`).join('; ')}`);
  const cp = c.claudePlan;
  const plan = cp == null ? '- Claude plan: NO DATA (background, not an alert)'
    : cp.windows.map(w => `- Claude ${w.label}: ${w.percentUsed}% used${w.resetsAt ? `, resets ${new Date(w.resetsAt).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}${w.projectedAtReset != null ? ` — on pace for ~${w.projectedAtReset}% by reset` : ''}`).join('\n')
      + (cp.extraUsage ? `\n- ${cp.extraUsage}` : '');
  return `[TODAY'S CALENDAR]\n${cal}\n\n[YESTERDAY'S WORK — commits pushed to GitHub, all accounts; unpushed local work is not visible]\n${work}\n\n[WORKLOAD]\n${load}\n\n[CLAUDE PLAN — personal Max]\n${plan}`;
}
