import { settings } from '../profile/settings';
import { etDate } from '../brain/freshness';
import { placeLabel, type PlaceSource } from '../location/stop-identity';
import { clock12, shortDate, weekdayOf, WEEKDAYS, type ChildDay, type ChildItem, type HouseholdChange } from './child-day';
import { away } from '../platform/here';
import { addDays, localDay, sayWhen } from '../platform/local-time';
import { localMoment } from '../utils/date';

export const CHILD_PAST_DAYS = 28;

export interface HouseholdDayRecord { date: string; child: ChildDay; changes: HouseholdChange[] }
export interface PastStop { arrivedAt: string; leftAt?: string | null; placeName?: string | null; placeSource?: PlaceSource | null }
export interface HouseholdNote { id: string; text: string; addedAt: string }

export interface PastClass { date: string; label: string; start: string | null; end: string | null; recorded: boolean; status: string | null; stops: string[] }


export function etInstant(date: string, hhmm: string): number {
  return localMoment(date, hhmm, settings.static.timezone);
}
// The house keeps its own time. When the operator is on another, say whose it is.
const etClock = (iso: string) => sayWhen(iso, settings.static.timezone, away() ? 'time-zone' : 'time');

export function pastClasses(date: string, today: ChildDay | null, tomorrow: ChildDay | null, history: HouseholdDayRecord[], stops: PastStop[], days = CHILD_PAST_DAYS): PastClass[] {
  const fixtures = (today ?? tomorrow)?.fixtures ?? [];
  const wanted = new Set([weekdayOf(date), weekdayOf(addDays(date, 1))].map(w => WEEKDAYS[w]));
  const names = new Set(fixtures.filter(f => f.days.some(d => wanted.has(d as typeof WEEKDAYS[number]))).map(f => f.label.toLowerCase()));
  const classes = fixtures.filter(f => names.has(f.label.toLowerCase()));
  const byDate = new Map(history.map(h => [h.date, h]));
  const out: PastClass[] = [];
  for (let n = 1; n <= days; n++) {
    const d = addDays(date, -n);
    const wd = WEEKDAYS[weekdayOf(d)];
    for (const f of classes.filter(c => c.days.includes(wd))) {
      const rec = byDate.get(d);
      const item: ChildItem | undefined = rec?.child.items.find(i => i.fixtureId === f.id || i.id === f.id);
      const start = rec ? item?.start ?? null : f.at;
      const end = rec ? item?.end ?? null : (f.at && f.durationMin ? endOf(f.at, f.durationMin) : null);
      const from = item?.leaveAt ?? start;
      const overlapping = from && end ? stops.filter(s => {
        const a = Date.parse(s.arrivedAt), b = s.leftAt ? Date.parse(s.leftAt) : a;
        return etDate(s.arrivedAt) === d && a < etInstant(d, end) && b > etInstant(d, from);
      }).sort((x, y) => x.arrivedAt.localeCompare(y.arrivedAt)) : [];
      out.push({ date: d, label: f.label, start, end, recorded: !!rec, status: rec ? item?.status ?? 'not on the kiosk' : null,
        stops: overlapping.map(s => `${placeLabel({ placeName: s.placeName ?? null, placeSource: s.placeSource ?? 'guess' }) ?? 'an unnamed stop'} ${etClock(s.arrivedAt)}–${s.leftAt ? etClock(s.leftAt) : 'still there'}`) });
    }
  }
  return out;
}

function endOf(at: string, min: number): string {
  const t = Number(at.slice(0, 2)) * 60 + Number(at.slice(3)) + min;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

const itemLine = (i: ChildItem) => {
  const when = i.start ? `${clock12(i.start)}${i.end ? `–${clock12(i.end)}` : ''}${i.leaveAt ? ` (leaves ${clock12(i.leaveAt)})` : ''}` : 'not on this day';
  const status = i.status === 'as-usual' ? 'as usual' : i.status.replace('-', ' ');
  return `- ${i.label} ${when}: ${status}${i.note ? ` (${i.note})` : ''}${i.usual ? `; weekly ${i.usual}` : ''}`;
};

function dayLines(label: string, rec: HouseholdDayRecord | null): string[] {
  if (!rec) return [`${label}: no read of ${settings.childName}'s kiosk for this day.`];
  const h = rec.child;
  return [`${label}:`, ...(h.items.length ? h.items.map(itemLine) : ['- nothing fixed']),
    ...(h.reminders.length ? [`- reminders on ${settings.childPossessive} kiosk: ${h.reminders.join('; ')}`] : []),
    ...rec.changes.map(c => `- changed ${etClock(c.at)} (${c.by === 'life' ? 'by Rupert' : `on ${settings.childPossessive} kiosk`}): ${c.text}`)];
}

export const formatHouseholdNotes = (notes: HouseholdNote[]): string[] => [
  `WHAT ${settings.operatorName.toUpperCase()} HAS TOLD YOU ABOUT ${settings.possessivePronoun.toUpperCase()} HOUSEHOLD:`,
  ...(notes.length ? notes.map(n => `- ${n.text} (${localDay(n.addedAt, settings.static.timezone)})`) : ['- nothing yet']),
];

export function formatChildDay(dateLabel: string, tomorrowLabel: string, today: HouseholdDayRecord | null, tomorrow: HouseholdDayRecord | null, past: PastClass[], notes: HouseholdNote[]): string {
  if (!today && !tomorrow) return `${settings.childName.toUpperCase()}'S DAY: not available (${settings.childPossessive} kiosk could not be read).`;
  const pastLines = past.map(p => {
    const when = p.start ? `${clock12(p.start)}${p.end ? `–${clock12(p.end)}` : ''}` : 'not on that day';
    const status = p.recorded ? (p.status === 'as-usual' ? '' : ` [${p.status}]`) : ' [usual time; that day was not recorded]';
    return `- ${shortDate(p.date)} ${p.label} ${when}${status}: ${p.stops.length ? p.stops.join('; ') : 'no stop of yours (home or moving)'}`;
  });
  return [
    `${settings.childName.toUpperCase()}'S DAY (${settings.childPossessive} kiosk, Otto; ${settings.childPossessive} fixed items only):`,
    ...dayLines(`Today, ${dateLabel}`, today),
    ...dayLines(`Tomorrow, ${tomorrowLabel}`, tomorrow),
    ...(pastLines.length ? [`WHERE YOU WERE DURING ${settings.childPossessive.toUpperCase()} PAST CLASSES (last ${CHILD_PAST_DAYS} days, from your stops; facts, no judgement):`, ...pastLines] : []),
    ...formatHouseholdNotes(notes),
  ].join('\n');
}
