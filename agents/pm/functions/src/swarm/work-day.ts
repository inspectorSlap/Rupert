import { getEventsBetween, type CalendarEvent } from '../calendar/reader';
import { db, admin } from '../firestore/admin';
import { getGmailApi } from '../gmail/auth';
import { localDateOf, localWallOf, startOfDay, zoneLabel } from '../calendar/wall-time';
import { getSchedulePreferences } from '../preferences/store';
import { startingWorkingDays, zone } from '../profile/settings';
import { addDays, isWorkingDate, type DayKey } from '../profile/working-days';

export const WINDOW = { startMin: 7 * 60, endMin: 18 * 60 } as const;
export const MERGE_GAP_MIN = 15;
export const BASELINE_WEEKDAYS = 30;
export const MIN_BASELINE_DAYS = 5;

export type LoadLevel = 'light' | 'normal' | 'heavy' | 'very-heavy' | 'no-baseline';
export interface Level { level: LoadLevel; median: number | null; p90: number | null; days: number }

export interface MeetingShape {
  count:           number;
  hours:           number;
  longestBlockMin: number;
  largestFreeMin:  number;
  firstStart:      string | null;
  lastEnd:         string | null;
  blocks:          string[];
}

export interface WorkDayReport {
  computedAt: string;
  window:     string;
  yesterday: {
    date: string; weekend: boolean;
    meetings: MeetingShape & { hoursLevel: Level; longestBlockLevel: Level };
    alerts:   { count: number; lastAt: string | null; level: Level };
    created:  { count: number; level: Level };
    updated:  { count: number; level: Level };
    inbox?:   { count: number; level: Level };
    sent?:    { count: number; level: Level };
  };
  today: {
    date: string; weekend: boolean;
    meetings: MeetingShape & { hoursLevel: Level; longestBlockLevel: Level };
  };
}

export const localDate = (d: Date): string => localDateOf(d, zone);

export function localMinutes(d: Date): number {
  const wall = localWallOf(d, zone);
  return Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16));
}

export const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function priorWeekdays(date: string, n: number, workingDays: readonly DayKey[] = startingWorkingDays): string[] {
  const out: string[] = [];
  for (let d = addDays(date, -1); out.length < n; d = addDays(d, -1)) if (isWorkingDate(d, workingDays)) out.push(d);
  return out;
}

export function mergeIntervals(iv: Array<[number, number]>, gap = 0): Array<[number, number]> {
  const s = iv.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a - last[1] <= gap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function dayIntervals(events: CalendarEvent[], date: string): Array<[number, number]> {
  const seen = new Set<string>();
  const out: Array<[number, number]> = [];
  for (const e of events) {
    if (e.isAllDay || e.isRupertHold || !e.start || !e.end) continue;
    const s = new Date(e.start), en = new Date(e.end);
    if (isNaN(s.getTime()) || isNaN(en.getTime())) continue;
    const sd = localDate(s), ed = localDate(en);
    if (sd > date || ed < date) continue;
    const a = Math.max(sd < date ? 0 : localMinutes(s), WINDOW.startMin);
    const b = Math.min(ed > date ? 24 * 60 : localMinutes(en), WINDOW.endMin);
    if (b <= a) continue;
    const key = `${a}-${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([a, b]);
  }
  return out;
}

export function meetingShape(iv: Array<[number, number]>): MeetingShape {
  const union = mergeIntervals(iv);
  const blocks = mergeIntervals(iv, MERGE_GAP_MIN);
  const busyMin = union.reduce((t, [a, b]) => t + (b - a), 0);
  let free = 0, cursor: number = WINDOW.startMin;
  for (const [a, b] of union) { free = Math.max(free, a - cursor); cursor = Math.max(cursor, b); }
  free = Math.max(free, WINDOW.endMin - cursor);
  return {
    count: iv.length,
    hours: Math.round(busyMin / 6) / 10,
    longestBlockMin: blocks.reduce((m, [a, b]) => Math.max(m, b - a), 0),
    largestFreeMin: free,
    firstStart: union.length ? hhmm(union[0][0]) : null,
    lastEnd: union.length ? hhmm(union[union.length - 1][1]) : null,
    blocks: blocks.map(([a, b]) => `${hhmm(a)}–${hhmm(b)}`),
  };
}

function quantile(sorted: number[], q: number): number {
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

export function levelVs(value: number, history: number[]): Level {
  if (history.length < MIN_BASELINE_DAYS) return { level: 'no-baseline', median: null, p90: null, days: history.length };
  const s = [...history].sort((a, b) => a - b);
  const median = quantile(s, 0.5), p90 = quantile(s, 0.9);
  const r = (x: number) => Math.round(x * 10) / 10;
  let level: LoadLevel;
  if (value > 0 && value >= p90 && value >= 2 * median) level = 'very-heavy';
  else if (value > p90) level = 'heavy';
  else if (value < 0.5 * median) level = 'light';
  else level = 'normal';
  return { level, median: r(median), p90: r(p90), days: history.length };
}

export interface CommsDay { alerts: number; created: number; updated: number; lastAlertMin: number | null }
const NO_COMMS: CommsDay = { alerts: 0, created: 0, updated: 0, lastAlertMin: null };

export function commsByDay(rows: Array<{ action?: unknown; at: Date | null; dryRun?: unknown }>): Map<string, CommsDay> {
  const m = new Map<string, CommsDay>();
  for (const r of rows) {
    if (!r.at || r.dryRun === true) continue;
    const d = localDate(r.at);
    const c = m.get(d) ?? { ...NO_COMMS };
    if (r.action === 'monitor') { c.alerts++; c.lastAlertMin = Math.max(c.lastAlertMin ?? 0, localMinutes(r.at)); }
    else if (r.action === 'create') c.created++;
    else if (r.action === 'edit') c.updated++;
    m.set(d, c);
  }
  return m;
}

export function countByDay(times: Array<Date | null>): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of times) if (t) m.set(localDate(t), (m.get(localDate(t)) ?? 0) + 1);
  return m;
}

export interface MailDays { inbox: Map<string, number> | null; sent: Map<string, number> | null }

export const localMidnight = (date: string): Date => startOfDay(date, zone);

export function buildWorkDayReport(now: Date, events: CalendarEvent[], comms: Map<string, CommsDay>, mail: MailDays = { inbox: null, sent: null }, workingDays: readonly DayKey[] = startingWorkingDays): WorkDayReport {
  const today = localDate(now), yesterday = addDays(today, -1);
  const shapeFor = (date: string) => {
    const shape = meetingShape(dayIntervals(events, date));
    const hist = priorWeekdays(date, BASELINE_WEEKDAYS, workingDays).map(d => meetingShape(dayIntervals(events, d)));
    return { ...shape, hoursLevel: levelVs(shape.hours, hist.map(h => h.hours)), longestBlockLevel: levelVs(shape.longestBlockMin, hist.map(h => h.longestBlockMin)) };
  };
  const baseDays = priorWeekdays(yesterday, BASELINE_WEEKDAYS, workingDays);
  const base = baseDays.map(d => comms.get(d) ?? NO_COMMS);
  const y = comms.get(yesterday) ?? NO_COMMS;
  const mailLevel = (m: Map<string, number> | null) => {
    if (!m) return undefined;
    const count = m.get(yesterday) ?? 0;
    return { count, level: levelVs(count, baseDays.map(d => m.get(d) ?? 0)) };
  };
  const inbox = mailLevel(mail.inbox), sent = mailLevel(mail.sent);
  return {
    computedAt: now.toISOString(),
    window: `${hhmm(WINDOW.startMin)}–${hhmm(WINDOW.endMin)} ${zoneLabel(zone, now)}`,
    yesterday: {
      date: yesterday, weekend: !isWorkingDate(yesterday, workingDays),
      meetings: shapeFor(yesterday),
      alerts: { count: y.alerts, lastAt: y.lastAlertMin == null ? null : hhmm(y.lastAlertMin), level: levelVs(y.alerts, base.map(b => b.alerts)) },
      created: { count: y.created, level: levelVs(y.created, base.map(b => b.created)) },
      updated: { count: y.updated, level: levelVs(y.updated, base.map(b => b.updated)) },
      ...(inbox ? { inbox } : {}),
      ...(sent ? { sent } : {}),
    },
    today: { date: today, weekend: !isWorkingDate(today, workingDays), meetings: shapeFor(today) },
  };
}

const CACHE_DOC = () => db.collection('swarm').doc('workDay');
export const MAX_REPORT_AGE_MS = 2 * 60 * 60_000;

export function excludeCalendars(events: CalendarEvent[], excluded: string[]): CalendarEvent[] {
  const ex = excluded.map(x => x.toLowerCase()).filter(Boolean);
  return ex.length ? events.filter(e => !ex.some(x => e.calendarName.toLowerCase().includes(x))) : events;
}

export function eventsPerCalendar(events: CalendarEvent[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of events) if (!e.isAllDay) out[e.calendarName] = (out[e.calendarName] ?? 0) + 1;
  return out;
}

type MailCache = Record<string, { inbox?: number; sent?: number }>;

export function mailDays(today: string, workingDays: readonly DayKey[] = startingWorkingDays): string[] {
  const yesterday = addDays(today, -1);
  return [...priorWeekdays(yesterday, BASELINE_WEEKDAYS, workingDays).reverse(), yesterday];
}

async function inboxCounts(days: string[]): Promise<Map<string, number>> {
  if (!days.length) return new Map();
  const snap = await db.collection('processed_messages')
    .where('processedAt', '>=', admin.firestore.Timestamp.fromDate(localMidnight(days[0])))
    .select('action', 'processedAt').get();
  const counts = countByDay(snap.docs.filter(d => d.get('action') === 'team-left-in-inbox').map(d => d.get('processedAt')?.toDate?.() ?? null));
  return new Map(days.map(d => [d, counts.get(d) ?? 0]));
}

async function sentCount(date: string): Promise<number> {
  const after = Math.floor(localMidnight(date).getTime() / 1000), before = Math.floor(localMidnight(addDays(date, 1)).getTime() / 1000);
  let n = 0, pageToken: string | undefined;
  do {
    const r = await getGmailApi().users.messages.list({ userId: 'me', labelIds: ['SENT'], q: `after:${after} before:${before}`, maxResults: 500, pageToken });
    n += r.data.messages?.length ?? 0;
    pageToken = r.data.nextPageToken ?? undefined;
  } while (pageToken);
  return n;
}

async function readMail(today: string, cache: MailCache, workingDays: readonly DayKey[]): Promise<{ mail: MailDays; cache: MailCache; errors: string[] }> {
  const days = mailDays(today, workingDays);
  const next: MailCache = Object.fromEntries(days.filter(d => cache[d]).map(d => [d, { ...cache[d] }]));
  const errors: string[] = [];
  const read = async (key: 'inbox' | 'sent', fetch: (missing: string[]) => Promise<Map<string, number>>): Promise<Map<string, number> | null> => {
    const missing = days.filter(d => typeof next[d]?.[key] !== 'number');
    try {
      const got = await fetch(missing);
      for (const d of missing) next[d] = { ...next[d], [key]: got.get(d) ?? 0 };
      return new Map(days.map(d => [d, next[d]![key]!]));
    } catch (err: any) {
      errors.push(`${key}: ${String(err?.message ?? err).slice(0, 120)}`);
      return null;
    }
  };
  const inbox = await read('inbox', inboxCounts);
  const sent = await read('sent', async (missing) => new Map(await Promise.all(missing.map(async d => [d, await sentCount(d)] as [string, number]))));
  return { mail: { inbox, sent }, cache: next, errors };
}

export async function computeAndCacheWorkDay(now = new Date()): Promise<{ ok: boolean; error: string | null; calendars?: Record<string, number>; excluded?: string[] }> {
  try {
    const today = localDate(now);
    const { workingDays } = await getSchedulePreferences();
    // Far enough back for the baseline, which is a longer stretch in a shorter work week.
    const from = new Date(`${[addDays(today, -46), mailDays(today, workingDays)[0]].sort()[0]}T00:00:00Z`);
    const to   = new Date(`${addDays(today, 1)}T12:00:00Z`);
    const [all, snap, cfg, prior] = await Promise.all([
      getEventsBetween(from, to, 1000),
      db.collection('classifications').where('timestamp', '>=', admin.firestore.Timestamp.fromDate(from)).select('action', 'timestamp', 'dryRun').get(),
      db.collection('config').doc('calendar_settings').get(),
      CACHE_DOC().get(),
    ]);
    const { mail, cache, errors: mailErrors } = await readMail(today, (prior.get('mailByDay') as MailCache | undefined) ?? {}, workingDays);
    const excluded = (cfg.get('workDayExcludedCalendars') as string[] | undefined) ?? [];
    const events = excludeCalendars(all, excluded);
    const comms = commsByDay(snap.docs.map(d => ({ action: d.get('action'), at: d.get('timestamp')?.toDate?.() ?? null, dryRun: d.get('dryRun') })));
    const report = buildWorkDayReport(now, events, comms, mail, workingDays);
    const error = mailErrors.length ? mailErrors.join('; ') : null;
    await CACHE_DOC().set({ report, error, attemptedAt: now.toISOString(), mailByDay: cache });
    return { ok: true, error, calendars: eventsPerCalendar(all), excluded };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 200);
    await CACHE_DOC().set({ error, attemptedAt: now.toISOString() }, { merge: true }).catch(() => undefined);
    return { ok: false, error };
  }
}

export function usableReport(report: WorkDayReport | undefined, now: Date): WorkDayReport | null {
  if (!report) return null;
  return localDate(new Date(report.computedAt)) === localDate(now) && now.getTime() - Date.parse(report.computedAt) < MAX_REPORT_AGE_MS ? report : null;
}

export async function readWorkDayReport(now = new Date()): Promise<{ report: WorkDayReport | null; error: string | null }> {
  try {
    const d = (await CACHE_DOC().get()).data() as { report?: WorkDayReport; error?: string | null } | undefined;
    return { report: usableReport(d?.report, now), error: d?.error ?? null };
  } catch (err: any) {
    return { report: null, error: String(err?.message ?? err).slice(0, 200) };
  }
}
