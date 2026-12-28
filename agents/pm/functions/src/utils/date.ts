import { sayWhen, type When } from '../platform/local-time';
import { zone } from '../profile/settings';

export const fmtDate = (ts: When): string => sayWhen(ts, zone, 'date');
export const fmtDateTime = (at: When, tz: string = zone): string => sayWhen(at, tz, 'day-time');
export const fmtTime = (at: When, tz: string = zone): string => sayWhen(at, tz, 'time');
export const fmtFullDate = (d: Date = new Date()): string => sayWhen(d, zone, 'full-date');

export function fmtNow(d?: Date): string {
  const now = d ?? (process.env['EVAL_FROZEN_NOW_ISO'] ? new Date(process.env['EVAL_FROZEN_NOW_ISO']) : new Date());
  return `${sayWhen(now, zone, 'full-date')} — ${sayWhen(now, zone, 'time-zone')}`;
}
