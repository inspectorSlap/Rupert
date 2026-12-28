// The one place a date is read, said or turned into a day. The servers run in UTC and people don't, so every date goes through
// here: what a model reads, what a person reads, and which day something belongs to. agents/life/test/one-clock.test.ts
// reads every agent's code and pages, and fails when any other file formats a date or works out a day by itself.
//
// Every function takes the time zone, and takes a moment in any form the services use: a Date, a database timestamp,
// milliseconds or seconds since 1970, an ISO date with or without an offset, or an email's Date header. A date with no offset
// is a local clock's.
//
// A zone is a name, like "Europe/Berlin", or HERE: wherever the person is. HERE goes by the moment, so a day before a trip stays
// the day it was. An agent says where that is with follow(); until then HERE is home.

export type When = Date | number | string | { toMillis(): number } | { toDate(): Date } | { seconds: number } | { _seconds: number } | null | undefined;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 86_400_000;
const two = (n: number): string => String(n).padStart(2, '0');

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

// ─── Where the person is ────────────────────────────────────────────────────────────────────────

export const HERE = 'here';
/** From this moment on, in milliseconds, the person was in this zone. */
export interface Stay { from: number; zone: string }
let home = 'UTC';
let stays: Stay[] = [];

/** Where home is, and each zone the person has gone to since, oldest first. Before the first they were home. */
export function follow(homeZone: string, moves: readonly Stay[] = []): void {
  home = homeZone;
  stays = moves.filter((s) => Number.isFinite(s?.from) && isZone(s.zone)).sort((a, b) => a.from - b.from);
}

/** Home's zone, for what stays there: the house, and a child's kiosk. */
export const homeZone = (): string => home;
/** The zone this computer or phone is set to. A server's says nothing about anyone. */
export const zoneOfThisDevice = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A zone's name, for a service that asks for one. HERE becomes the zone the person was in at that moment, or is in now. */
export function zoneAt(when: When = new Date(), zone: string = HERE): string {
  if (zone !== HERE) return zone;
  if (!stays.length) return home;
  const at = instantOf(when, HERE)?.getTime() ?? Date.now();
  return [...stays].reverse().find((s) => s.from <= at)?.zone ?? home;
}

/** Whether clocks where the person is, or was at that moment, differ from the ones at home. */
export const away = (when: When = new Date()): boolean => stays.length > 0 && [new Date(), instantOf(when, HERE)].some(
  (at) => at !== null && aheadBy(at.getTime(), zoneAt(at)) !== aheadBy(at.getTime(), home));

const readers = new Map<string, Intl.DateTimeFormat>();
function reader(zone: string): Intl.DateTimeFormat {
  let f = readers.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    readers.set(zone, f);
  }
  return f;
}

export interface Clock { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }

/** What a clock on the wall in `zone` shows at a moment. `weekday` is 0 for Sunday. */
export function clockOf(when: When, zone: string): Clock | null {
  const at = instantOf(when, zone);
  if (!at) return null;
  const p = Object.fromEntries(reader(zoneAt(at, zone)).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return {
    year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, second: p.second,
    weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(),
  };
}

const aheadBy = (at: number, zone: string): number => {
  const c = clockOf(at, zone)!;
  return Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second) - Math.floor(at / 1000) * 1000;
};

/** The moment a clock in `zone` shows this. A time the clocks skip becomes the one an hour later; one they repeat, the first. */
export function fromClock(year: number, month: number, day: number, hour: number, minute: number, second: number, zone: string): Date {
  if (zone === HERE) {
    // The latest place whose clock showed this while the person was there. After a flight east no clock did: then the newest.
    const read = [...stays.map((s) => s.zone).reverse(), home].map((z) => ({ z, at: fromClock(year, month, day, hour, minute, second, z) }));
    return (read.find(({ z, at }) => zoneAt(at) === z) ?? read[0]).at;
  }
  const shown = Date.UTC(year, month - 1, day, hour, minute, second);
  const before = aheadBy(shown - DAY_MS, zone), after = aheadBy(shown + DAY_MS, zone);
  const ahead = [before, after].find((o) => aheadBy(shown - o, zone) === o) ?? before;
  return new Date(shown - ahead);
}

/** Whether this names a time zone, like "Europe/Berlin". */
export function isZone(name: unknown): name is string {
  if (typeof name !== 'string' || !name) return false;
  try { reader(name); return true; } catch { return false; }
}

/** What people call the zone at that moment, such as "Germany Time". */
export function zoneName(zone: string, at: When = new Date()): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: zoneAt(at, zone), timeZoneName: 'shortGeneric' })
    .formatToParts(instantOf(at, zone) ?? new Date()).find((p) => p.type === 'timeZoneName')?.value ?? zone;
}

/** The moment meant, or null when it can't be read. */
export function instantOf(when: When, zone: string): Date | null {
  if (when === null || when === undefined || when === '') return null;
  const valid = (d: Date): Date | null => (Number.isNaN(d.getTime()) ? null : d);
  if (when instanceof Date) return valid(when);
  if (typeof when === 'number') return valid(new Date(Math.abs(when) < 1e11 ? when * 1000 : when));   // seconds or milliseconds
  if (typeof when === 'object') {
    if ('toMillis' in when) return valid(new Date(when.toMillis()));
    if ('toDate' in when) return valid(when.toDate());
    return valid(new Date(('seconds' in when ? when.seconds : when._seconds) * 1000));
  }
  const text = when.trim();
  if (/^\d{10}$|^\d{13}$/.test(text)) return instantOf(Number(text), zone);
  const day = DAY.exec(text);
  if (day) return fromClock(+day[1], +day[2], +day[3], 0, 0, 0, zone);
  const clock = CLOCK.exec(text);
  if (clock) return fromClock(+clock[1], +clock[2], +clock[3], +clock[4], +clock[5], +(clock[6] ?? 0), zone);
  return valid(new Date(text));
}

const offsetText = (at: Date, zone: string, colon: string): string => {
  const minutes = Math.round(aheadBy(at.getTime(), zone) / 60_000), size = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${two(Math.floor(size / 60))}${colon}${two(size % 60)}`;
};

/** For a machine or a model: the local clock with its offset, "2026-12-22T22:38:00+01:00". The same moment, so nothing is lost. */
export function localIso(when: When, zone: string): string {
  const at = instantOf(when, zone), c = clockOf(at, zone);
  if (!at || !c) return '';
  return `${c.year}-${two(c.month)}-${two(c.day)}T${two(c.hour)}:${two(c.minute)}:${two(c.second)}${offsetText(at, zone, ':')}`;
}

/** The local calendar day, "2026-12-22". */
export function localDay(when: When, zone: string): string {
  const c = clockOf(when, zone);
  return c ? `${c.year}-${two(c.month)}-${two(c.day)}` : '';
}

/** Another calendar day, counted from this one. Days are not always 24 hours, so never add milliseconds. */
export function addDays(day: string, count: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + count)).toISOString().slice(0, 10);
}

/** How many calendar days from one day to another. */
export const daysBetween = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

/** The calendar day a person wrote, "december 14 2026", or '' when it isn't one. */
export function dayWritten(text: string): string {
  const at = new Date(`${text} UTC`);
  return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 10);
}

/** Whether this is a real calendar day and nothing more: "2026-12-22", never "2026-02-30". */
export const isDay = (text: unknown): text is string => typeof text === 'string' && DAY.test(text.trim()) && addDays(text.trim(), 0) === text.trim();

/** The weekday of a calendar day, 0 for Sunday. */
export function weekdayOf(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The moment a calendar day begins: midnight, or the first moment after it where the clocks skip midnight. */
export const startOfDay = (day: string, zone: string): Date => atClock(day, '00:00', zone);

/** The moment a local clock shows `time` ("07:00") on `day`. */
export function atClock(day: string, time: string, zone: string): Date {
  const [y, m, d] = day.split('-').map(Number), [hh, mm] = time.split(':').map(Number);
  return fromClock(y, m, d, hh, mm, 0, zone);
}

export type Style = 'hour' | 'time' | 'time-zone' | 'weekday' | 'weekday-short' | 'weekday-time' | 'weekday-hour' | 'day' | 'month-day' | 'long-day' | 'short-date' | 'stamp' | 'stamp-zone' | 'date' | 'full-date' | 'day-time' | 'day-time-zone' | 'date-time' | 'formal' | 'full';

const STYLES: Record<Style, Intl.DateTimeFormatOptions> = {
  'hour': { hour: 'numeric' },                                                                                                     // 4 PM
  'time': { hour: 'numeric', minute: '2-digit' },                                                                                  // 4:38 PM
  'time-zone': { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },                                                      // 4:38 PM EST
  'weekday': { weekday: 'long' },                                                                                                  // Tuesday
  'weekday-short': { weekday: 'short' },                                                                                           // Tue
  'weekday-time': { weekday: 'short', hour: 'numeric', minute: '2-digit' },                                                        // Tue 4:38 PM
  'weekday-hour': { weekday: 'short', hour: 'numeric' },                                                                           // Tue 4 PM
  'month-day': { month: 'long', day: 'numeric' },                                                                                  // December 22
  'day': { weekday: 'short', month: 'short', day: 'numeric' },                                                                     // Tue, Dec 22
  'long-day': { weekday: 'long', month: 'long', day: 'numeric' },                                                                  // Tuesday, December 22
  'short-date': { month: 'short', day: 'numeric' },                                                                                // Dec 22
  'stamp': { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },                                                 // Dec 22, 4:38 PM
  'stamp-zone': { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },                     // Dec 22, 4:38 PM EST
  'date': { month: 'short', day: 'numeric', year: 'numeric' },                                                                     // Dec 22, 2026
  'full-date': { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' },                                                // Tuesday, December 22, 2026
  'day-time': { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },                            // Tue, Dec 22, 4:38 PM
  'day-time-zone': { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }, // Tue, Dec 22, 4:38 PM EST
  'formal': { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },          // Tuesday, December 22 at 4:38 PM EST
  'date-time': { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' },                            // Dec 22, 2026, 4:38 PM
  'full': { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },   // … at 4:38 PM EST
};

/** For a person. `unknown` is what to say when there is no date. On a trip every time names its zone, so none is taken for home's. */
export function sayWhen(when: When, zone: string, style: Style = 'day-time', unknown = 'unknown'): string {
  const at = instantOf(when, zone);
  if (!at) return unknown;
  const named = zone === HERE && 'hour' in STYLES[style] && away(at) ? { timeZoneName: 'short' as const } : {};
  return new Intl.DateTimeFormat('en-US', { ...STYLES[style], ...named, timeZone: zoneAt(at, zone) }).format(at).replace(/\u202f/g, ' ');
}

// ─── The converter ──────────────────────────────────────────────────────────────────────────────

// A date with an offset, standing alone: not part of an id, a path or a web address.
const EDGE = '(?<![\\w\\-/.%])', END = '(?![\\w\\-/%])';
const ISO = new RegExp(`${EDGE}\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,9})?)?(?:Z|[+-]\\d{2}:?\\d{2}| (?:UTC|GMT))${END}`, 'g');
const MAIL = new RegExp(`${EDGE}(?:(?:${DAYS.join('|')}), +)?\\d{1,2} (?:${MONTHS.join('|')}) \\d{4} \\d{2}:\\d{2}(?::\\d{2})? (?:[+-]\\d{4}|GMT|UTC|Z)(?: \\([A-Za-z ]+\\))?${END}`, 'g');
const PLAIN = new RegExp(`${EDGE}(?:${DAYS.join('|')}) (?:${MONTHS.join('|')}) \\d{2} \\d{4} \\d{2}:\\d{2}:\\d{2} GMT[+-]\\d{4}(?: \\([A-Za-z ]+\\))?`, 'g');
// "dueDate": "1766440800000", in JSON as it is or quoted inside more JSON. The name has to end like a date's, so an id is left alone.
const COUNTED = /(\\*"(?:\w*(?:[dD]ate|[tT]ime|[dD]ue|[sS]tart|[eE]nd|[sS]tamp|[cC]reated|[cC]losed|[uU]pdated|At|_at)|at|ts|dt|sunrise|sunset)(?:Ms|_ms)?\\*"\s*:\s*)(\\*")?(1[4-9]\d{8}(?:\d{3})?)(?:\\*")?(?=\s*[,}\]])/g;
// A database timestamp written out as JSON.
const STORED = /\{\s*(\\*")_?seconds\\*"\s*:\s*(\d{9,10})\s*,\s*\\*"_?nanoseconds\\*"\s*:\s*\d+\s*\}/g;
const LINK = /https?:\/\/[^\s"'<>)\]]+/g;

function convertText(text: string, zone: string): string {
  if (!/\d{2}:\d{2}|1[4-9]\d{8}/.test(text)) return text;
  const links: string[] = [];
  const held = text.replace(LINK, (l) => `\u0000${links.push(l) - 1}\u0000`);
  const iso = (s: string): string => localIso(s.replace(/ (?:UTC|GMT)$/, 'Z').replace(' ', 'T'), zone) || s;
  const mail = (s: string): string => {
    const at = instantOf(s.replace(/ \([A-Za-z ]+\)$/, ''), zone), c = clockOf(at, zone);
    return at && c ? `${DAYS[c.weekday]}, ${c.day} ${MONTHS[c.month - 1]} ${c.year} ${two(c.hour)}:${two(c.minute)}:${two(c.second)} ${offsetText(at, zone, '')}` : s;
  };
  return held
    .replace(ISO, iso).replace(MAIL, mail).replace(PLAIN, mail)
    .replace(COUNTED, (all, key: string, quote: string | undefined, ms: string) => {
      if (ms.length === 10 && /ms\\*"\s*:\s*$/i.test(key)) return all;   // a length of time, not a date
      const mark = quote ?? /^\\*"/.exec(key)![0];
      return `${key}${mark}${localIso(Number(ms), zone)}${mark}`;
    })
    .replace(STORED, (_, mark: string, s: string) => `${mark}${localIso(Number(s), zone)}${mark}`)
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => links[Number(i)]);
}

/** Every date in anything, on the local clock. Text, or whatever holds text. The moments stay the same, and so does the rest. */
export function toLocal<T>(value: T, zone: string): T {
  if (typeof value === 'string') return convertText(value, zone) as T;
  if (value instanceof Date) return localIso(value, zone) as T;
  if (Array.isArray(value)) return value.map((v) => toLocal(v, zone)) as T;
  if (value && typeof value === 'object') {
    if (typeof (value as { toMillis?: unknown }).toMillis === 'function') return localIso(value as unknown as When, zone) as T;
    if (Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toLocal(v, zone)])) as T;
  }
  return value;
}

interface Said { role: string; content: unknown }

/** What goes to a model, on the local clock: its instructions, what people said and what the tools returned, and the facts its
 *  judge is given, so both read the same times. What the model itself said stays as it was. */
export function modelInputInLocalTime<R extends { system?: string; user?: string; messages?: readonly unknown[]; substrate?: object }>(request: R, zone: string): R {
  return {
    ...request,
    ...(request.system !== undefined && { system: toLocal(request.system, zone) }),
    ...(request.user !== undefined && { user: toLocal(request.user, zone) }),
    ...(request.messages && { messages: request.messages.map((m) => ((m as Said).role === 'assistant' ? m : toLocal(m, zone))) }),
    ...(request.substrate && {
      substrate: Object.fromEntries(Object.entries(request.substrate).map(([k, v]) => [k, k.startsWith('grounding.') ? toLocal(v, zone) : v])),
    }),
  };
}
