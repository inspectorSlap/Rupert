import { settings as installation } from '../profile/settings';
import { daysBetween, localDay, sayWhen } from '../platform/local-time';
const TZ = installation.static.timezone;

export interface ChatHistoryEntry {
  transient?: boolean;
  role: 'user' | 'assistant';
  content: string;

  sentAt?: string;
}

function etDay(d: Date): string {
  return localDay(d, TZ);
}

export function sentStamp(sentAt: string | undefined, now: Date): string {
  const d = sentAt ? new Date(sentAt) : null;
  if (!d || isNaN(d.getTime())) return '[Sent: time not recorded]';
  const time = sayWhen(d, TZ, 'time');
  if (etDay(d) === etDay(now)) return `[Sent today, ${time} ${installation.timeZoneLabel}]`;
  const day = sayWhen(d, TZ, 'day');
  const days = daysBetween(etDay(d), etDay(now));
  const ago = days === 1 ? 'yesterday' : days > 1 ? `${days} days ago` : 'later than now';
  return `[Sent ${day}, ${time} ${installation.timeZoneLabel}, ${ago}]`;
}

export function datedHistory(history: ChatHistoryEntry[], now = new Date()): { role: 'user' | 'assistant'; content: string }[] {
  return (history ?? []).map(h => h.role === 'user'
    ? { role: 'user' as const, content: `${sentStamp(h.sentAt, now)}\n${h.content}` }
    : { role: 'assistant' as const, content: h.content });
}
