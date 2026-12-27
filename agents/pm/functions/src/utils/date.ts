import { isNaiveIso, resolveEventTime } from '../calendar/wall-time';
import { zone } from '../profile/settings';


export function fmtDate(ts: any): string {
  if (!ts) return 'unknown';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: zone });
}

function instantOf(iso: string, tz: string): Date {
  return isNaiveIso(iso) ? resolveEventTime(iso, tz).instant : new Date(iso);
}

export function fmtDateTime(iso: string, tz: string = zone): string {
  return instantOf(iso, tz).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: tz,
  });
}

export function fmtTime(iso: string, tz: string = zone): string {
  return instantOf(iso, tz).toLocaleString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: tz,
  });
}

export function fmtFullDate(d = new Date()): string {
  return d.toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: zone,
  });
}

export function fmtNow(d?: Date): string {
  const actual = d ?? (process.env['EVAL_FROZEN_NOW_ISO']
    ? new Date(process.env['EVAL_FROZEN_NOW_ISO'])
    : new Date());
  const datePart = actual.toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: zone,
  });
  const timePart = actual.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short',
  });
  return `${datePart} — ${timePart}`;
}
