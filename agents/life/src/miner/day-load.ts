import { settings } from '../profile/settings';
import { he } from '../profile/pronouns';
import type { DayContext } from '../brain/day-context';
import type { CalEvent } from './gather';

export type Load = 'light' | 'normal' | 'heavy' | 'very-heavy';
type PmLevel = Load | 'no-baseline';
interface Level { level: PmLevel; median: number | null; p90: number | null; days: number }
interface Meetings {
  count: number; hours: number; longestBlockMin: number; largestFreeMin: number;
  firstStart: string | null; lastEnd: string | null; blocks: string[]; hoursLevel: Level; longestBlockLevel: Level;
}
export interface WorkDay {
  computedAt: string;
  yesterday: { date: string; weekend: boolean; meetings: Meetings; alerts: { count: number; lastAt: string | null; level: Level }; created: { count: number; level: Level } };
  today: { date: string; weekend: boolean; meetings: Meetings };
}

export interface DayLoad {
  yesterday: { date: string; lines: string[]; overall: Load | null; heavyKinds: string[] };
  today: { lines: string[]; longestBlockMin: number | null };
}

const LEVELS: readonly string[] = ['light', 'normal', 'heavy', 'very-heavy', 'no-baseline'];
const isLevel = (x: any): x is Level => !!x && LEVELS.includes(x.level);
const isMeetings = (x: any): x is Meetings => !!x && typeof x.hours === 'number' && typeof x.longestBlockMin === 'number' && Array.isArray(x.blocks)
  && isLevel(x.hoursLevel) && isLevel(x.longestBlockLevel);

export function parseWorkDay(raw: unknown, date: string): WorkDay | null {
  const w = raw as any;
  if (!w || typeof w !== 'object' || w.today?.date !== date) return null;
  if (!isMeetings(w.today.meetings) || !isMeetings(w.yesterday?.meetings)) return null;
  if (typeof w.yesterday.alerts?.count !== 'number' || !isLevel(w.yesterday.alerts.level)) return null;
  if (typeof w.yesterday.created?.count !== 'number' || !isLevel(w.yesterday.created.level)) return null;
  return w as WorkDay;
}

const toMin = (t: string | null | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function clock(t: string): string {
  const m = toMin(t);
  if (m == null) return t;
  const h = Math.floor(m / 60) % 24, mm = m % 60;
  return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const hrs = (min: number) => `${Math.round(min / 6) / 10} h`;
const LABEL: Record<PmLevel, string> = { light: 'LIGHT', normal: 'normal', heavy: 'HEAVY', 'very-heavy': 'VERY HEAVY', 'no-baseline': 'no baseline yet' };
const etMinutes = (iso: string): number => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: settings.static.timezone, hour: 'numeric', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  return (Number(p.find(x => x.type === 'hour')!.value) % 24) * 60 + Number(p.find(x => x.type === 'minute')!.value);
};

export function commitLoad(work: DayContext['work']): Load | null {
  const b = work?.busy?.level;
  if (!b) return null;
  return b === 'one of the busiest days' ? 'very-heavy' : b === 'busy for you' ? 'heavy' : b === 'typical' ? 'normal' : 'light';
}

export function overallLoad(levels: Array<Load | null>): Load | null {
  const known = levels.filter((l): l is Load => l != null);
  if (known.length === 0) return null;
  const heavy = known.filter(l => l === 'heavy' || l === 'very-heavy').length;
  if (known.includes('very-heavy') || heavy >= 2) return 'very-heavy';
  if (heavy === 1) return 'heavy';
  if (known.length === levels.length && known.every(l => l === 'light')) return 'light';
  return 'normal';
}

const known = (l: PmLevel): Load | null => (l === 'no-baseline' ? null : l);

function meetingLine(m: Meetings, judged = true): string {
  if (m.count === 0) return 'Meetings: none';
  const longest = m.blocks.find(b => { const [a, z] = b.split('–').map(toMin); return a != null && z != null && z - a === m.longestBlockMin; });
  const usual = m.longestBlockLevel.median != null ? ` (${settings.possessivePronoun} usual longest block ${hrs(m.longestBlockLevel.median)})` : '';
  const verdict = judged ? ` — ${LABEL[m.longestBlockLevel.level]}${usual}` : '';
  return `Meetings: ${m.count} (${m.hours} h); longest unbroken block ${hrs(m.longestBlockMin)}${longest ? ` (${longest.split('–').map(clock).join('–')})` : ''}${verdict}; largest open stretch ${hrs(m.largestFreeMin)}`;
}

export function readDayLoad(date: string, workDayRaw: unknown, work: DayContext['work'], personalToday: CalEvent[]): DayLoad {
  const wd = parseWorkDay(workDayRaw, date);
  const y: string[] = [];
  const kinds: Array<{ name: string; level: Load | null }> = [];

  if (wd) {
    const ym = wd.yesterday.meetings, a = wd.yesterday.alerts, c = wd.yesterday.created;
    if (wd.yesterday.weekend) y.push(`(${wd.yesterday.date} was a weekend day — levels are against ${settings.possessivePronoun} weekdays)`);
    y.push(meetingLine(ym));
    const ratio = a.level.median ? ` (${Math.round((a.count / a.level.median) * 10) / 10}× ${settings.possessivePronoun} usual ${a.level.median})` : '';
    y.push(`Client comms that needed ${settings.objectPronoun} (Rupert/Alert): ${a.count} — ${LABEL[a.level.level]}${ratio}${a.lastAt ? `, the last at ${clock(a.lastAt)}` : ''}`);
    y.push(`Client requests that became tickets: ${c.count} — ${LABEL[c.level.level]}${c.level.median != null ? ` (usual ${c.level.median})` : ''}`);
    kinds.push({ name: 'meetings', level: known(ym.longestBlockLevel.level) }, { name: 'client comms', level: known(a.level.level) }, { name: 'tickets', level: known(c.level.level) });
  } else {
    y.push("Meetings, client comms and tickets: NO DATA — PM's work-day analytics didn't arrive. Don't guess how busy the day was from the rest.");
    kinds.push({ name: 'meetings', level: null }, { name: 'client comms', level: null }, { name: 'tickets', level: null });
  }
  const cl = commitLoad(work);
  if (work) y.push(`Code pushed to GitHub: ${work.commits} commit(s) — ${cl ? LABEL[cl] : 'no baseline'} (local, unpushed work is invisible)`);
  kinds.push({ name: 'code', level: work ? cl : null });

  const overall = wd ? overallLoad(kinds.map(k => k.level)) : null;
  const heavyKinds = kinds.filter(k => k.level === 'heavy' || k.level === 'very-heavy').map(k => k.name);
  y.push(overall == null ? `Overall: CAN'T TELL — meetings and client work couldn't be read, and commits alone don't show how busy ${he('was')}.`
    : `Overall: ${LABEL[overall]}${heavyKinds.length ? ` — heavy in ${heavyKinds.join(', ')}` : ''}. Effort adds up across kinds of work; a lot of one kind is still a full day.`);

  const t: string[] = [overall == null ? "Carried from yesterday: NO DATA — can't tell how heavy yesterday was; don't guess it."
    : `Carried from yesterday: ${LABEL[overall]}`];
  if (wd) {
    const tm = wd.today.meetings;
    t.push(meetingLine(tm, false));
    const end = toMin(tm.lastEnd);
    const next = end == null ? undefined : personalToday.filter(e => !e.allDay && e.start)
      .map(e => ({ e, at: etMinutes(e.start!) })).filter(x => x.at >= end && x.at - end <= 180).sort((p, q) => p.at - q.at)[0];
    if (next && tm.lastEnd && end != null) t.push(`Last work meeting ends ${clock(tm.lastEnd)}; next personal commitment "${next.e.title}" at ${clock(`${Math.floor(next.at / 60)}:${String(next.at % 60).padStart(2, '0')}`)} — ${next.at - end} min between them`);
  } else t.push("Today's work meetings: NO DATA (PM's analytics didn't arrive).");
  return { yesterday: { date: wd?.yesterday.date ?? '', lines: y, overall, heavyKinds }, today: { lines: t, longestBlockMin: wd?.today.meetings.longestBlockMin ?? null } };
}

export function formatDayLoad(d: DayLoad, yesterdayLabel?: string): string {
  const when = yesterdayLabel ?? (d.yesterday.date || undefined);
  return `YESTERDAY'S LOAD${when ? ` (${when})` : ''}:\n${d.yesterday.lines.map(l => `- ${l}`).join('\n')}\n\nTODAY'S SHAPE:\n${d.today.lines.map(l => `- ${l}`).join('\n')}`;
}
