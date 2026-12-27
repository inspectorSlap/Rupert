import { zone } from '../profile/settings';

export function requestedWeekday(text: string): string | null {
  const m = (text ?? '').toLowerCase().match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  return m ? m[1] : null;
}

export function weekdayOf(iso: string, tz = zone): string {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'long', timeZone: tz }).toLowerCase();
}

export function dateInTz(iso: string, tz = zone): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
}

export interface WeekdayCheck {
  requested:       string | null;
  resolvedDate:    string;
  resolvedWeekday: string;
  match:           boolean;
}

export function checkWeekday(requestText: string, startIso: string, tz = zone): WeekdayCheck {
  const requested       = requestedWeekday(requestText);
  const resolvedWeekday = weekdayOf(startIso, tz);
  const resolvedDate    = dateInTz(startIso, tz);
  return {
    requested,
    resolvedDate,
    resolvedWeekday,
    match: requested === null ? true : requested === resolvedWeekday,
  };
}
