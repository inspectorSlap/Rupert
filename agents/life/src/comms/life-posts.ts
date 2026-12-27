import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { deliver, type DeliverySourceId } from './deliver';
import { CODE } from './made-by';

const TZ = settings.static.timezone;
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const dayClock = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const dayOnly = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });

export function hm(min: number): string {
  const m = Math.max(0, Math.round(min));
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
}

export interface Post { source: DeliverySourceId; category: string; title: string; body: string; grounding: Record<string, string> }

export function sleepPost(sessionDate: string, d: any): Post | null {
  const total = typeof d?.totalDurationMinutes === 'number' ? d.totalDurationMinutes : null;
  if (total == null || !d?.startTime || !d?.endTime) return null;
  const st = d.stages ?? {};
  const stage = (k: string, label: string) => {
    const v = typeof d?.[`${k}Minutes`] === 'number' ? d[`${k}Minutes`] : typeof st?.[k] === 'number' ? st[k] : null;
    return v != null ? `${label} ${hm(v)}` : null;
  };
  const parts = [stage('deep', 'deep'), stage('rem', 'REM'), stage('light', 'light')].filter(Boolean);
  const score = typeof d.sleepScore === 'number' ? `Score ${d.sleepScore}. ` : '';
  return {
    source: 'sleep', category: 'sleep',
    title: `Slept ${hm(total)}`,
    body: `${clock(String(d.startTime))} to ${clock(String(d.endTime))}. ${score}${parts.length ? `${parts.join(', ')}.` : ''}`.trim(),
    grounding: { sessionDate, totalMin: String(total) },
  };
}

export interface CalEvent { id: string; title: string; start: string; end?: string; isAllDay?: boolean; location?: string }
const evWhen = (e: CalEvent) => e.isAllDay ? `${dayOnly(e.start.slice(0, 10))}, all day` : dayClock(e.start);

export type RupertCalendarWrite =
  | { change: 'added' | 'removed'; event: CalEvent }
  | { change: 'moved' | 'renamed'; event: CalEvent; before: CalEvent };

export function calendarChangePost(w: RupertCalendarWrite): Post {
  const e = w.event;
  const p = (title: string, body: string): Post =>
    ({ source: 'calendar', category: 'calendar', title, body, grounding: { eventId: e.id, change: w.change } });
  switch (w.change) {
    case 'added': return p(`Added: ${e.title}`, `${evWhen(e)}${e.location ? `, ${e.location}` : ''}`);
    case 'moved': return p(`Moved: ${e.title}`, `${evWhen(w.before)} → ${evWhen(e)}`);
    case 'renamed': return p(`Renamed: ${e.title}`, `Was "${w.before.title}", ${evWhen(e)}`);
    case 'removed': return p(`Removed: ${e.title}`, `Was ${evWhen(e)}`);
  }
}

export function lifeEventPost(change: 'logged' | 'ended' | 'retracted', ev: { id: string; label?: string; kind?: string; start?: string; end?: string | null; note?: string | null }): Post {
  const label = ev.label || ev.kind || 'Life event';
  const range = ev.start ? (ev.end && ev.end !== ev.start ? `${dayOnly(ev.start)} to ${dayOnly(ev.end)}` : ev.end ? dayOnly(ev.start) : `since ${dayOnly(ev.start)}`) : '';
  const title = change === 'logged' ? `Logged: ${label}` : change === 'ended' ? `Ended: ${label}` : `Retracted: ${label}`;
  const when = [range, ev.kind].filter(Boolean).join(' · ');
  return { source: 'life-events', category: 'life-event', title, body: [when, ev.note?.trim()].filter(Boolean).join('\n\n'), grounding: { lifeEventId: ev.id, change } };
}

export async function post(p: Post | null): Promise<void> {
  if (!p) return;
  try {
    await deliver({ madeBy: CODE, source: p.source, category: p.category, title: p.title, body: p.body, grounding: p.grounding, suppressPush: true });
  } catch (e: any) {
    logger.warn('life-posts: feed post failed (non-fatal)', { source: p.source, title: p.title, err: e?.message });
  }
}
