import { settings } from '../profile/settings';
export type ChildItemStatus = 'as-usual' | 'new-time' | 'moved-here' | 'moved-away' | 'cancelled' | 'one-off' | 'changed';

export interface ChildItem {

  id: string;
  label: string;
  kind: string | null;

  start: string | null;
  end: string | null;

  leaveAt: string | null;
  status: ChildItemStatus;

  usual: string | null;

  note: string | null;

  movable: boolean;
  fixtureId: string | null;
}

export interface ChildFixture { id: string; label: string; kind: string | null; days: string[]; at: string | null; durationMin: number | null; makeup: string | null }

export interface ChildDay {
  source: 'otto';

  revision: number | null;
  items: ChildItem[];

  reminders: string[];

  fixtures: ChildFixture[];
}

export interface HouseholdChange {
  at: string;

  by: 'life' | 'otto';
  itemId: string;
  text: string;
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

type Json = Record<string, any>;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const addDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const weekStart = (date: string) => addDays(date, -weekdayOf(date));
const minus = (hhmm: string | null, min: number | null): string | null => {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm) || !min) return null;
  const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) - min;
  if (t < 0) return null;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

export function clock12(hhmm: string | null): string {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return hhmm ?? '';
  const h = Number(hhmm.slice(0, 2)), m = hhmm.slice(3);
  return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

export function shortDate(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`)).replace(',', '');
}

function fixtureOf(f: Json): ChildFixture {
  const days = (Array.isArray(f?.recur?.days) ? f.recur.days : []).map((d: unknown) => num(d)).filter((d: number | null): d is number => d !== null && d >= 0 && d <= 6);
  const mk = f?.makeup && num(f.makeup.day) !== null ? `${WEEKDAYS[num(f.makeup.day)!]} ${str(f.makeup.at) ?? ''}`.trim() : null;
  return { id: String(f.id), label: String(f.label ?? f.id), kind: str(f.kind), days: days.map((d: number) => WEEKDAYS[d]), at: str(f.at), durationMin: num(f.duration), makeup: mk };
}

const usualOf = (f: ChildFixture) => `${f.days.join(', ')}${f.at ? ` ${clock12(f.at)}` : ''}`;

export function childDay(date: string, compiled: { revision?: unknown; phases?: Json[] }, source: { fixtures?: Json[]; occurrences?: Json[]; oneoffs?: Json[] }): ChildDay {
  const w = weekdayOf(date);
  const rawFixtures = Array.isArray(source.fixtures) ? source.fixtures : [];
  const fixtures = rawFixtures.map(fixtureOf);
  const byId = new Map(fixtures.map(f => [f.id, f]));
  const rawById = new Map(rawFixtures.map(f => [String(f.id), f]));
  const occurrences = (Array.isArray(source.occurrences) ? source.occurrences : []).filter(o => o && typeof o.date === 'string');
  const oneoffs = (Array.isArray(source.oneoffs) ? source.oneoffs : []).filter(o => o && typeof o.date === 'string');
  const todays = oneoffs.filter(o => o.date === date);
  const timed = todays.filter(o => o.kind !== 'note');
  const reminders = oneoffs.filter(o => o.kind === 'note' && (o.date === date || (o.scope === 'week' && weekStart(o.date) === weekStart(date)))).map(o => String(o.label ?? o.id));
  const phases = (Array.isArray(compiled.phases) ? compiled.phases : []).filter(p => p && p.hard === true);
  const seen = new Set<string>();
  const items: ChildItem[] = [];

  for (const p of phases) {
    const id = String(p.id);
    seen.add(id);
    const f = byId.get(id);
    const start = str(p.start), end = str(p.end);
    const base = { id, label: String(p.label ?? id), kind: str(p.kind), start, end, leaveAt: minus(start, num(p.travelBuffer)), movable: p.canMakeup === true, fixtureId: f?.id ?? null };
    if (f) {
      const onItsDay = f.days.includes(WEEKDAYS[w]);
      if (!onItsDay) items.push({ ...base, status: 'moved-here', usual: usualOf(f), note: `moved here from its usual ${usualOf(f)}` });
      else if (f.at && start && start !== f.at) items.push({ ...base, status: 'new-time', usual: usualOf(f), note: `at ${clock12(start)} instead of ${clock12(f.at)}` });
      else items.push({ ...base, status: 'as-usual', usual: usualOf(f), note: null });
      continue;
    }
    const scope = id.includes(':') ? id.slice(0, id.indexOf(':')) : null;
    const owner = timed.find(o => o.id === scope || (o.ops ?? []).some((e: Json) => (e.op === 'insert' && e.block?.id === id) || (e.op === 'replace' && e.with?.id === id)));
    if (owner) { items.push({ ...base, status: 'one-off', usual: null, note: String(owner.label ?? owner.id) }); continue; }
    const adjust = timed.find(o => (o.ops ?? []).some((e: Json) => e.op === 'adjustSchool'));
    if (id === 'school' && adjust) { items.push({ ...base, status: 'changed', usual: null, note: String(adjust.label ?? adjust.id) }); continue; }
    items.push({ ...base, status: 'as-usual', usual: null, note: null });
  }

  for (const f of fixtures) {
    if (seen.has(f.id) || !f.days.includes(WEEKDAYS[w])) continue;
    const raw = rawById.get(f.id) ?? {};
    const base = { id: f.id, label: f.label, kind: f.kind, start: null, end: null, leaveAt: null, usual: usualOf(f), movable: false, fixtureId: f.id };
    const week = occurrences.filter(o => o.fixtureId === f.id && weekStart(o.date) === weekStart(date));
    const away = week.find(o => o.date !== date && o.skip !== true);
    if (away) { items.push({ ...base, status: 'moved-away', note: `moved to ${shortDate(away.date)}${(str(away.at) ?? f.at) ? ` ${clock12(str(away.at) ?? f.at)}` : ''}` }); continue; }
    const cancelledBy = timed.find(o => (o.ops ?? []).some((e: Json) => e.op === 'cancel' && (e.target?.id === f.id || (raw.tag && e.target?.tag === raw.tag))));
    const skipped = week.find(o => o.date === date && o.skip === true);
    const why = cancelledBy ? String(cancelledBy.label ?? cancelledBy.id) : skipped ? 'skipped this week' : timed.map(o => String(o.label ?? o.id)).join('; ') || 'not on the kiosk today';
    items.push({ ...base, status: 'cancelled', note: why });
  }

  items.sort((a, b) => (a.start ?? '99:99').localeCompare(b.start ?? '99:99') || a.label.localeCompare(b.label));
  return { source: 'otto', revision: num(compiled.revision), items, reminders, fixtures };
}

const signature = (i: ChildItem) => [i.status, i.start, i.end, i.note].join('|');

export function describeChange(prev: ChildItem | undefined, next: ChildItem | undefined, dayWord: string): string {
  const name = (next ?? prev)!.label;
  const was = prev?.start ? ` (${clock12(prev.start)})` : '';
  if (!next) return `${name}${was} is no longer on ${settings.childName}'s day ${dayWord}.`;
  switch (next.status) {
    case 'moved-away': return `${settings.childName}'s ${name} ${dayWord}${was} ${next.note ?? 'moved'}.`;
    case 'cancelled': return `${settings.childName}'s ${name} ${dayWord}${was} is off: ${next.note ?? 'cancelled'}.`;
    case 'new-time': return `${settings.childName}'s ${name} ${dayWord} is at ${clock12(next.start)}${prev?.start && prev.start !== next.start ? ` instead of ${clock12(prev.start)}` : ''}.`;
    case 'moved-here': return `${settings.childName}'s ${name} is on ${dayWord} at ${clock12(next.start)} (usually ${next.usual}).`;
    case 'one-off': return `New on ${settings.childName}'s day ${dayWord}: ${name} at ${clock12(next.start)} (${next.note}).`;
    case 'changed': return `${settings.childName}'s ${name} ${dayWord}: ${next.note}, ${clock12(next.start)}–${clock12(next.end)}.`;
    default: return `${settings.childName}'s ${name} is back on ${dayWord} at ${clock12(next.start)}.`;
  }
}

export function itemChanges(prev: ChildDay, next: ChildDay, dayWord: string): { itemId: string; text: string }[] {
  const before = new Map(prev.items.map(i => [i.id, i]));
  const after = new Map(next.items.map(i => [i.id, i]));
  const out: { itemId: string; text: string }[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id), b = after.get(id);
    if (a && b && signature(a) === signature(b)) continue;
    if (!a && b?.status === 'as-usual') continue;
    out.push({ itemId: id, text: describeChange(a, b, dayWord) });
  }
  return out;
}
