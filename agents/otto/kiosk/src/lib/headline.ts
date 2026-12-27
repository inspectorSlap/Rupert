/**
 * The day headline's source of truth: the notable events across the week ahead, so the tile
 * can show "COMING UP" (time to get ahead) and escalate to a hero only on a
 * genuinely big-event day. Urgency-ranked (soonest first), NOT every routine block — just the
 * things worth looking up for: recurring fixtures (soccer) and per-date specials (games,
 * trips, appointments). A SPECIAL today is what earns the hero; a routine fixture just lists.
 */
import type { Fixture, Occurrence, OneOff, Weekday } from './scheduleV2/types';
import { dateKey } from './phases';

export interface HeadlineEvent {
  key: string; // "YYYY-MM-DD"
  dayLabel: string; // "Today" / "Tomorrow" / "Wed" / "Next Wed"
  label: string;
  time?: string; // "HH:mm"
  special: boolean; // a per-date one-off/occurrence (hero-worthy) vs a recurring fixture (just lists)
  daysAway: number; // 0..6
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Weeks are calendar weeks, Sunday to Saturday — not "the next 7 days". A day past this
 * Saturday is NEXT week, and says so ("Next Wed"): on a Thursday, next Wednesday's book fair
 * must not read as "Wed", which reads as this week.
 */
function relLabel(daysAway: number, d: Date, now: Date): string {
  if (daysAway === 0) return 'Today';
  if (daysAway === 1) return 'Tomorrow';
  return daysAway > 6 - now.getDay() ? `Next ${WD[d.getDay()]}` : WD[d.getDay()];
}

/** The Saturday that ends the Sun–Sat week containing date-key `key`. */
function weekEndKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return dateKey(new Date(y, m - 1, d + (6 - day)));
}

/**
 * The headline supplies the day itself (relLabel), so a reminder whose LABEL also bakes in a
 * day word — "Wear Green Today!" — would double up into "Tomorrow · Wear Green Today!". Strip a
 * trailing self-dated word so it reads cleanly ("Tomorrow · Wear green"). */
function cleanLabel(label: string): string {
  const stripped = label.replace(/[\s,·–—-]*\btoday\b!*\s*$/i, '').trim();
  return stripped || label;
}

/** A 'note' one-off is a top-bar reminder (wear green, spirit week), not a timed event. */
const isNote = (o: OneOff): boolean => o.kind === 'note';

/** Whole days from date-key `a` to `b` (local midnight diff, DST-safe via round). */
function daysBetweenKeys(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const da = new Date(ay, am - 1, ad).getTime();
  const db = new Date(by, bm - 1, bd).getTime();
  return Math.round((db - da) / 86400000);
}

/** A one-off's event time, if it pins one (the first insert/replace with a clock time). */
function oneoffTime(o: OneOff): string | undefined {
  for (const op of o.ops) {
    if (op.op === 'insert' && op.block.place && 'at' in op.block.place) return op.block.place.at;
    if (op.op === 'replace' && op.with.place && 'at' in op.with.place) return op.with.place.at;
  }
  return undefined;
}

const toMin = (t?: string): number => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 9999);

/**
 * Notable events over the next `days` days, soonest first. One-offs and occurrences are
 * SPECIAL (per-date — a game, a trip, an appointment); fixtures on their recur day are
 * routine (practice). A fixture placed via an occurrence that day isn't double-counted.
 */
export function headlineEvents(
  src: { fixtures: Fixture[]; occurrences: Occurrence[]; oneoffs: OneOff[] } | null,
  now: Date,
  days = 7,
): HeadlineEvent[] {
  if (!src) return [];
  const { fixtures, occurrences, oneoffs } = src;
  const out: HeadlineEvent[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const key = dateKey(d);
    const dayLabel = relLabel(i, d, now);

    for (const o of oneoffs.filter((x) => x.date === key && !isNote(x))) {
      out.push({ key, dayLabel, label: cleanLabel(o.label), time: oneoffTime(o), special: true, daysAway: i });
    }
    for (const oc of occurrences.filter((x) => x.date === key && !x.skip)) {
      const fx = fixtures.find((f) => f.id === oc.fixtureId);
      if (fx) out.push({ key, dayLabel, label: cleanLabel(fx.label), time: oc.at ?? (fx.at !== 'varies' ? fx.at : undefined), special: true, daysAway: i });
    }
    for (const fx of fixtures) {
      if (!fx.recur.days.includes(d.getDay() as Weekday)) continue;
      if (occurrences.some((oc) => oc.fixtureId === fx.id && oc.date === key)) continue; // already placed
      out.push({ key, dayLabel, label: cleanLabel(fx.label), time: fx.at && fx.at !== 'varies' ? fx.at : undefined, special: false, daysAway: i });
    }
  }
  out.sort((a, b) => a.daysAway - b.daysAway || toMin(a.time) - toMin(b.time));
  return out;
}

/** The big-day hero event — a SPECIAL happening today — or null (then the tile just lists). */
export function heroToday(events: HeadlineEvent[]): HeadlineEvent | null {
  return events.find((e) => e.daysAway === 0 && e.special) ?? null;
}

/* ─────────────────────────── reminder lane (notes) ──────────────────────────── */

/** A top-bar reminder — "wear green", "spirit week". Not a timed event; see ReminderLane. */
export interface Reminder {
  id: string;
  label: string;
  scope: 'day' | 'week';
  today: boolean; // active right now (today falls within its span) → shown prominently
  dayLabel: string; // "Today" / "Tomorrow" / "Thu" — the day it starts (for upcoming ones)
  daysAway: number; // whole days from today to its start (0 = starts today; <0 = already running)
}

const addDaysKey = (key: string, n: number): string => {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + n));
};

/**
 * Top-bar reminders active within the next `days` days — the 'note' one-offs (wear green,
 * spirit week), which are NOT timed calendar events and so never belong in the "coming up"
 * headline. A day-note spans its date; a week-note spans from its date to the Saturday that
 * ends that calendar week (Sun–Sat), so it is "THIS WEEK" only in its own week. A note is shown if its
 * span intersects [today, today+days). Each carries `today` (active now → shown prominently
 * with no day word) and, for upcoming ones, a `dayLabel` ("Thu · Wear green"). Active-today
 * reminders first, then upcoming soonest-first.
 */
export function dayReminders(
  src: { oneoffs: OneOff[] } | null,
  now: Date,
  days = 7,
): Reminder[] {
  if (!src) return [];
  const todayKey = dateKey(now);
  const horizon = addDaysKey(todayKey, days - 1);
  const out: Reminder[] = [];
  for (const o of src.oneoffs) {
    if (!isNote(o) || typeof o.date !== 'string') continue;
    const scope: 'day' | 'week' = o.scope === 'week' ? 'week' : 'day';
    const startKey = o.date;
    const endKey = scope === 'week' ? weekEndKey(startKey) : startKey;
    if (endKey < todayKey) continue; // fully in the past
    if (startKey > horizon) continue; // beyond the horizon
    const daysAway = daysBetweenKeys(todayKey, startKey);
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.max(daysAway, 0));
    out.push({
      id: o.id,
      label: cleanLabel(o.label),
      scope,
      today: startKey <= todayKey && todayKey <= endKey,
      dayLabel: relLabel(Math.max(daysAway, 0), d, now),
      daysAway,
    });
  }
  out.sort((a, b) => Number(b.today) - Number(a.today) || a.daysAway - b.daysAway);
  return out;
}
