import { fromClock, localDay, localIso, startOfDay, zoneName } from '../platform/local-time';

export { startOfDay };
export const zoneLabel = (tz: string, at: Date = new Date()): string => zoneName(tz, at);

/** What a clock in `tz` shows, "2026-12-26T09:30:00". */
export const localWallOf = (instant: Date, tz: string): string => localIso(instant, tz).slice(0, 19);

/** The calendar date it is in `tz`, "2026-12-26". */
export const localDateOf = (instant: Date, tz: string): string => localDay(instant, tz);

/** How far a clock in `tz` is ahead of UTC at this moment. */
export const offsetMs = (at: number, tz: string): number => Date.parse(`${localWallOf(new Date(at), tz)}Z`) - Math.floor(at / 1000) * 1000;

/** The instant a clock in `tz` shows this. A time the clocks skip becomes the one an hour later; one they repeat, the first. */
export const wallToUTC = (y: number, mo: number, day: number, hh: number, mm: number, tz: string, ss = 0): Date =>
  fromClock(y, mo, day, hh, mm, ss, tz);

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
    : fromClock(+y, +mo, +d, +hh, +mm, ss ? +ss : 0, tz);
  if (Number.isNaN(instant.getTime())) throw new Error(`invalid datetime: "${input}"`);
  return { local: localWallOf(instant, tz), instant, iso: instant.toISOString(), tz };
}
