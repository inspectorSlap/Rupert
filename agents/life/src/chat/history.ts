import { settings as installation } from '../profile/settings';
const TZ = installation.static.timezone;

export interface ChatHistoryEntry {
  transient?: boolean;
  role: 'user' | 'assistant';
  content: string;

  sentAt?: string;
}

function etDay(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: TZ });
}

export function sentStamp(sentAt: string | undefined, now: Date): string {
  const d = sentAt ? new Date(sentAt) : null;
  if (!d || isNaN(d.getTime())) return '[Sent: time not recorded]';
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ });
  if (etDay(d) === etDay(now)) return `[Sent today, ${time} ${installation.timeZoneLabel}]`;
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: TZ });
  const days = Math.round((Date.parse(`${etDay(now)}T12:00:00Z`) - Date.parse(`${etDay(d)}T12:00:00Z`)) / 86_400_000);
  const ago = days === 1 ? 'yesterday' : days > 1 ? `${days} days ago` : 'later than now';
  return `[Sent ${day}, ${time} ${installation.timeZoneLabel}, ${ago}]`;
}

export function datedHistory(history: ChatHistoryEntry[], now = new Date()): { role: 'user' | 'assistant'; content: string }[] {
  return (history ?? []).map(h => h.role === 'user'
    ? { role: 'user' as const, content: `${sentStamp(h.sentAt, now)}\n${h.content}` }
    : { role: 'assistant' as const, content: h.content });
}
