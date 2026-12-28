import { settings as installation, settings } from '../profile/settings';

/** One block of a compiled day, as the kiosk renders it. */
export type Phase = { id: string; label: string; kind: string; start: string; end?: string; [k: string]: any };

// The stored shapes are Otto's own: one copy, in his folder.
import type { Block, Effect, Occurrence, OneOff, TargetRef } from '../../../otto/schedule';
import { sayWhen } from '../platform/local-time';
export type { Effect, FrameId, Occurrence, OneOff, TargetRef } from '../../../otto/schedule';
export type BlockV2 = Block;

export function hhmmToMin(s: any): number | null {
  if (typeof s !== 'string') return null;
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}
export function slugify(s: string): string {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'event';
}
function assertHHMM(v: string | undefined, field: string): void {
  if (v != null && hhmmToMin(v) == null) throw new Error(`${field} must be "HH:mm" (24-hour)`);
}
function assertDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('date must be "YYYY-MM-DD"');
}

/* ─────────────────────────── one-off builders ───────────────────────────── */

export function buildDayOff(date: string, label = 'No school'): OneOff {
  assertDate(date);
  return { id: `day-off-${date}`, date, label, source: 'manual', ops: [{ op: 'setFrame', frame: 'open' }] };
}

export function buildHalfDay(date: string, bounds: { start?: string; end?: string; wake?: string }): OneOff {
  assertDate(date);
  assertHHMM(bounds.start, 'start'); assertHHMM(bounds.end, 'end'); assertHHMM(bounds.wake, 'wake');
  if (!bounds.start && !bounds.end && !bounds.wake) throw new Error('half_day needs at least one of start / end / wake');
  const adjust: Effect = { op: 'adjustSchool' };
  if (bounds.start) adjust.start = bounds.start;
  if (bounds.end) adjust.end = bounds.end;
  if (bounds.wake) adjust.wake = bounds.wake;
  return { id: `half-day-${date}`, date, label: 'Half day', source: 'manual', ops: [adjust] };
}

export function buildCancel(date: string, target: TargetRef, label?: string): OneOff {
  assertDate(date);
  const key = 'id' in target ? target.id : 'tag' in target ? target.tag : target.frame;
  return { id: `cancel-${slugify(key)}-${date}`, date, label: label ?? `Cancel ${key}`, source: 'manual', ops: [{ op: 'cancel', target }] };
}

export function buildInsert(date: string, block: BlockV2, label?: string): OneOff {
  assertDate(date);
  return { id: `add-${block.id}-${date}`, date, label: label ?? block.label, source: 'manual', ops: [{ op: 'insert', block }] };
}

export const CHAT_NOTE_PREFIX = 'chat-note-';

export function buildNote(date: string, label: string, scope: 'day' | 'week' = 'day'): OneOff {
  assertDate(date);
  const text = String(label ?? '').trim().slice(0, 40);
  if (!text) throw new Error('label is required for a day note');
  if (scope !== 'day' && scope !== 'week') throw new Error('scope must be "day" or "week"');
  return { id: `${CHAT_NOTE_PREFIX}${slugify(text)}-${date}`, date, label: text, source: 'manual', kind: 'note', scope, ops: [] };
}

export function buildBlock(input: { label: string; at: string; duration?: number; kind?: string; tag?: string; detail?: string }): BlockV2 {
  if (!input.label || !input.label.trim()) throw new Error('label is required');
  assertHHMM(input.at, 'at');
  if (hhmmToMin(input.at) == null) throw new Error('at (HH:mm) is required for a one-time event');
  return {
    id: slugify(input.label),
    label: input.label.trim(),
    kind: (input.kind || 'rec') as BlockV2['kind'], // Otto checks it
    tag: input.tag || 'activity',
    duration: typeof input.duration === 'number' && input.duration > 0 ? Math.round(input.duration) : 60,
    move: 'fixed',
    place: { at: input.at },
    ...(input.detail && input.detail.trim() ? { detail: input.detail.trim() } : {}),
  };
}

/* ─────────────────────────── occurrence builder ─────────────────────────── */

export function buildOccurrence(input: { fixtureId: string; date: string; at?: string; skip?: boolean }): Occurrence {
  if (!input.fixtureId) throw new Error('fixtureId is required');
  assertDate(input.date);
  assertHHMM(input.at, 'at');
  const occ: Occurrence = { fixtureId: input.fixtureId, date: input.date };
  if (input.at) occ.at = input.at;
  if (input.skip != null) occ.skip = !!input.skip;
  return occ;
}

/* ─────────────────────── merge helpers (edit-what-you-fetched) ───────────── */

export function upsertOneOff(list: OneOff[], o: OneOff): OneOff[] {
  const rest = (list || []).filter(x => x.id !== o.id);
  return [...rest, o];
}

export function upsertOccurrence(list: Occurrence[], occ: Occurrence): Occurrence[] {
  const rest = (list || []).filter(x => !(x.fixtureId === occ.fixtureId && x.date === occ.date));
  return [...rest, occ];
}

export function removeOneOff(list: OneOff[], id: string): OneOff[] {
  return (list || []).filter(x => x.id !== id);
}

export function removeOccurrence(list: Occurrence[], fixtureId: string, date: string): Occurrence[] {
  return (list || []).filter(x => !(x.fixtureId === fixtureId && x.date === date));
}

export function blockTargetId(oneoffs: OneOff[], date: string, id: string): string {
  for (const o of oneoffs ?? []) {
    if (o.date !== date) continue;
    for (const op of o.ops ?? []) if (op.op === 'insert' && id === `${o.id}:${op.block.id}`) return op.block.id;
  }
  return id;
}

/* ─────────────────────────── read summary ───────────────────────────────── */

interface ScheduleV2 {
  tz?: string;
  baseline?: any;
  fixtures?: any[];
  occurrences?: any[];
  oneoffs?: any[];
}

export function withWeekday(date: unknown): string {
  const d = String(date ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  return `${d} (${sayWhen(d, settings.static.timezone, 'weekday').slice(0, 3)})`;
}

export function summarizeV2(s: ScheduleV2): string {
  const frames = s.baseline?.frames ?? {};
  const win = (['school', 'open'] as const)
    .filter(f => frames[f])
    .map(f => `${f}: wake ${frames[f].wake ?? '?'}, sleep ${frames[f].sleep ?? '?'}${(frames[f].anchors ?? []).filter((a: any) => a.role === 'block').map((a: any) => `, ${a.label} ${a.at}–${a.end ?? '?'}`).join('')}`)
    .join('\n  ') || '(none)';
  const fixtures = (s.fixtures ?? [])
    .map((f: any) => `• ${f.label} (id:${f.id}) — ${(f.recur?.days ?? []).join('/')} @ ${f.at ?? 'varies'}${f.recur?.pick ? ` [pick ${f.recur.pick}]` : ''}`)
    .join('\n  ') || '(none)';
  const occ = (s.occurrences ?? [])
    .map(o => `• ${o.fixtureId} on ${withWeekday(o.date)}${o.at ? ' @ ' + o.at : ''}${o.skip ? ' [SKIP]' : ''}`)
    .join('\n  ') || '(none)';
  const one = (s.oneoffs ?? [])
    .map((o: any) => `• ${withWeekday(o.date)}: ${o.label} — ${o.kind === 'note' ? `day note${o.scope === 'week' ? ' (all week)' : ''}` : (o.ops ?? []).map((op: any) => op.op).join(', ')} (id:${o.id})`)
    .join('\n  ') || '(none)';
  return `BASELINE FRAMES:\n  ${win}\n\nFIXTURES (recurring):\n  ${fixtures}\n\nTHIS WEEK'S OCCURRENCES:\n  ${occ}\n\nONE-OFFS (dated effects):\n  ${one}\n\ntimezone: ${s.tz ?? installation.static.timezone}`;
}
