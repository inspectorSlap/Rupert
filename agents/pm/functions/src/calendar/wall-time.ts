/** How far a clock in `tz` is ahead of UTC at this moment. */
export const offsetMs = (at: number, tz: string): number => Date.parse(`${localWallOf(new Date(at), tz)}Z`) - at;

/** The instant a clock in `tz` shows this. A time the clocks skip becomes the one an hour later; one they repeat, the first. */
export function wallToUTC(y: number, mo: number, day: number, hh: number, mm: number, tz: string, ss = 0): Date {
  const naive = Date.UTC(y, mo - 1, day, hh, mm, ss);
  const before = offsetMs(naive - 86_400_000, tz), after = offsetMs(naive + 86_400_000, tz);
  const offset = [before, after].find(o => offsetMs(naive - o, tz) === o) ?? before;
  return new Date(naive - offset);
}

/** Midnight at the start of a calendar date, or the day's first moment where the clocks skip midnight. */
export function startOfDay(date: string, tz: string): Date {
  const [y, mo, d] = date.split('-').map(Number);
  return wallToUTC(y, mo, d, 0, 0, tz);
}

/** The calendar date it is in `tz`, "2026-12-26". */
export function localDateOf(instant: Date, tz: string): string {
  return localWallOf(instant, tz).slice(0, 10);
}

export function localWallOf(instant: Date, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(instant).map(x => [x.type, x.value]),
  );
  const hour = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day}T${hour}:${p.minute}:${p.second}`;
}

export interface ResolvedTime {
  local:   string;
  instant: Date;
  iso:     string;
  tz:      string;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

export function isNaiveIso(s: string): boolean {
  const m = ISO_RE.exec((s ?? '').trim());
  return !!m && !m[7];
}

export function resolveEventTime(input: string, tz: string): ResolvedTime {
  const s = (input ?? '').trim();
  const m = ISO_RE.exec(s);
  if (!m) throw new Error(`not an ISO datetime: "${input}"`);
  const [, y, mo, d, hh, mm, ss, zone] = m;
  const instant = zone
    ? new Date(s)
    : wallToUTC(+y, +mo, +d, +hh, +mm, tz, ss ? +ss : 0);
  if (Number.isNaN(instant.getTime())) throw new Error(`invalid datetime: "${input}"`);
  return { local: localWallOf(instant, tz), instant, iso: instant.toISOString(), tz };
}

export function zoneLabel(tz: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortGeneric' })
    .formatToParts(at).find(p => p.type === 'timeZoneName')?.value ?? tz;
}
