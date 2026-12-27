import { settings } from '../profile/settings';
const TZ = settings.static.timezone;

/** The date on a local clock, as 2026-12-26. */
export const localDate = (ms: number, timeZone = TZ): string => new Date(ms).toLocaleDateString('en-CA', { timeZone });

/** The moment a local clock shows `time` ("07:00") on `day`, in any time zone and across a clock change. */
export function localMoment(day: string, time: string, timeZone = TZ): number {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  const shown = (ms: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(ms).map(x => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  };
  let at = wanted;
  for (let i = 0; i < 2; i++) at += wanted - shown(at);
  return at;
}

/** When `day` begins. That is midnight, except where the clocks go forward at midnight and the day begins at 01:00. */
export function startOfDay(day: string, timeZone = TZ): number {
  const midnight = localMoment(day, '00:00', timeZone);
  return localDate(midnight, timeZone) === day ? midnight : midnight + 3600_000;
}

export function fmtDate(ts: any): string {
  if (!ts) return 'unknown';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ });
}

export function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: TZ,
  });
}

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: TZ,
  });
}

export function fmtFullDate(d = new Date()): string {
  return d.toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: TZ,
  });
}

export function fmtNowET(d = new Date()): string {
  const datePart = d.toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: TZ,
  });
  const timePart = d.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: TZ, timeZoneName: 'short',
  });
  return `${datePart} — ${timePart}`;
}
