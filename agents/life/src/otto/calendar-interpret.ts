import { settings as installation } from '../profile/settings';
import type { OttoScheduleV2 } from './admin-client';
import { planEdit, type Edit, type EditRequest } from './edits';
import { slugify } from './schedule-ops-v2';
import type { PersonalCalendarEvent } from '../gmail/calendar';

const ET = installation.static.timezone;

export { OTTO_TAG } from './person-title';
import { OTTO_TAG } from './person-title';

const VALID_BLOCK_KINDS = new Set(['getready', 'school', 'rec', 'hw', 'dinner', 'sport', 'evening', 'bed']);
function safeKind(k: string | undefined): string {
  const v = (k || '').toLowerCase().trim();
  return VALID_BLOCK_KINDS.has(v) ? v : 'rec';
}

/* ─────────────────────────── tag selection (the SEAM) ───────────────────────── */

export function isTaggedForOtto(title: string | undefined): boolean {
  return (title || '').toLowerCase().includes(OTTO_TAG);
}

export function stripTag(title: string | undefined): string {
  return (title || '')
    .replace(new RegExp(OTTO_TAG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function selectTaggedEvents(events: PersonalCalendarEvent[]): PersonalCalendarEvent[] {
  return (events || []).filter(e => isTaggedForOtto(e.title));
}

/* ───────────────────── deterministic event → when parsing ───────────────────── */

export interface EventWhen {
  dateKey: string;
  at: string | null;
  durationMin: number | null;
  isAllDay: boolean;
}

function etParts(iso: string): { dateKey: string; hhmm: string } {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return { dateKey: `${get('year')}-${get('month')}-${get('day')}`, hhmm: `${get('hour')}:${get('minute')}` };
}

export function parseEventWhen(event: PersonalCalendarEvent): EventWhen {
  if (event.isAllDay) {
    return { dateKey: (event.start || '').slice(0, 10), at: null, durationMin: null, isAllDay: true };
  }
  const { dateKey, hhmm } = etParts(event.start);
  const durationMin = event.end
    ? Math.max(0, Math.round((new Date(event.end).getTime() - new Date(event.start).getTime()) / 60000))
    : null;
  return { dateKey, at: hhmm, durationMin, isAllDay: false };
}

/* ───────────────────── the LLM's op-decision → a v2 op ───────────────────────── */

export type OttoOpKind =
  | 'add_activity' | 'relocate_fixture' | 'skip_fixture'
  | 'day_off' | 'half_day' | 'cancel_activity' | 'none';

export interface OttoOpDecision {
  kind:       OttoOpKind;
  fixtureId?: string;
  label?:     string;
  blockKind?: string;
  detail?:    string;
  start?:     string;
  end?:       string;
  wake?:      string;
  reason:     string;
}

const VALID_OP_KINDS = new Set<OttoOpKind>([
  'add_activity', 'relocate_fixture', 'skip_fixture', 'day_off', 'half_day', 'cancel_activity', 'none',
]);

export function parseProposedOp(content: unknown[]): OttoOpDecision {
  const str = (v: unknown): string | undefined =>
    (typeof v === 'string' && v.trim()) ? v.trim() : undefined;
  const block = (content || []).find(
    (b: any) => b && b.type === 'tool_use' && b.name === 'propose_otto_op',
  ) as any;
  const inp = (block && block.input && typeof block.input === 'object') ? block.input : {};
  const kind: OttoOpKind = VALID_OP_KINDS.has(inp.kind) ? inp.kind : 'none';
  return {
    kind,
    fixtureId: str(inp.fixtureId),
    label:     str(inp.label),
    blockKind: str(inp.blockKind),
    detail:    str(inp.detail),
    start:     str(inp.start),
    end:       str(inp.end),
    wake:      str(inp.wake),
    reason:    str(inp.reason) ?? (kind === 'none' ? 'no actionable Otto change' : 'proposed by calendar interpreter'),
  };
}

export function calOneOffId(event: PersonalCalendarEvent): string {
  return `cal-${slugify(event.id)}`;
}

/** The change an event asks for; no edit when it asks for none. */
export interface DerivedOp {
  calendarUid: string;
  opKind:      OttoOpKind;
  date:        string;
  edit:        Edit | null;
  summary:     string;
  reason:      string;
}

export function buildDerivedOp(decision: OttoOpDecision, event: PersonalCalendarEvent, when: EventWhen, sched: OttoScheduleV2 = {}): DerivedOp {
  const { fixtureId, start, end, wake, reason } = decision;
  const date = when.dateKey, at = when.at ?? undefined, name = decision.label ?? fixtureId;
  const change = (summary: string, request: EditRequest): DerivedOp => ({
    calendarUid: event.id, opKind: decision.kind, date, summary, reason,
    edit: planEdit(request, sched, { id: calOneOffId(event), source: 'calendar', calendarUid: event.id }),
  });

  switch (decision.kind) {
    case 'add_activity': {
      const label = (decision.label || stripTag(event.title) || 'Activity').trim();
      if (!at) throw new Error(`"${label}" is an all-day event with no start time — add a time on the calendar so Otto can place it.`);
      return change(`Add "${label}" at ${at} on ${date}`, {
        kind: 'add', date, label, at, duration: when.durationMin ?? undefined, blockKind: safeKind(decision.blockKind), detail: decision.detail,
      });
    }
    case 'day_off': return change(`No school on ${date}`, { kind: 'day_off', date });
    case 'half_day': return change(`Half day on ${date}${end ? ` (out ${end})` : ''}`, { kind: 'half_day', date, start, end, wake });
    case 'cancel_activity':
      if (!fixtureId) throw new Error('cancel_activity needs a fixtureId (which activity to cancel)');
      return change(`Cancel ${name} on ${date}`, { kind: 'cancel', date, id: fixtureId, label: decision.label });
    case 'relocate_fixture':
      if (!fixtureId) throw new Error('relocate_fixture needs a fixtureId (which recurring activity moved)');
      return change(`Move ${name} to ${date}${at ? ` @ ${at}` : ''}`, { kind: 'occurrence', date, fixtureId, label: decision.label, at });
    case 'skip_fixture':
      if (!fixtureId) throw new Error('skip_fixture needs a fixtureId (which recurring activity to skip)');
      return change(`Skip ${name} on ${date}`, { kind: 'occurrence', date, fixtureId, label: decision.label, skip: true });
    case 'none':
    default:
      return { calendarUid: event.id, opKind: 'none', date, edit: null, summary: `No Otto change — ${reason}`, reason };
  }
}

/* ─────────────── ledger diff — idempotency + reverse-on-untag ────────────────── */

export interface LedgerEntryLite {
  calendarUid: string;
  signature:   string;
  date?:       string;   // the day it is about
  end?:        string;   // when the event ends, as the calendar has it
}

export function eventSignature(e: PersonalCalendarEvent): string {
  const raw = [e.title ?? '', e.start ?? '', e.end ?? '', e.description ?? ''].join('\u0001');
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

export interface TaggedDiff {
  toApply:       PersonalCalendarEvent[];
  toForgetUids: string[];
  toReverseUids: string[];
  unchangedUids: string[];
}

/** An all-day end is the day after the last one. An entry saved without an end is over once its day is. */
function hasEnded(entry: LedgerEntryLite, now: Date): boolean {
  if (entry.end?.includes('T')) return new Date(entry.end) <= now;
  const today = etParts(now.toISOString()).dateKey;
  return entry.end ? entry.end <= today : !!entry.date && entry.date < today;
}

export function diffTaggedEvents(tagged: PersonalCalendarEvent[], ledger: LedgerEntryLite[], now = new Date()): TaggedDiff {
  const ledgerSig = new Map((ledger || []).map(l => [l.calendarUid, l.signature]));
  const taggedUids = new Set((tagged || []).map(e => e.id));
  const toApply: PersonalCalendarEvent[] = [];
  const unchangedUids: string[] = [];
  for (const e of tagged || []) {
    if (ledgerSig.get(e.id) === eventSignature(e)) unchangedUids.push(e.id);
    else toApply.push(e);
  }
  // The calendar lists only what hasn't ended, so an entry that is gone after its own end was not untagged or deleted.
  const gone = (ledger || []).filter(l => !taggedUids.has(l.calendarUid));
  const toForgetUids = gone.filter(l => hasEnded(l, now)).map(l => l.calendarUid);
  const toReverseUids = gone.filter(l => !hasEnded(l, now)).map(l => l.calendarUid);
  return { toApply, toReverseUids, toForgetUids, unchangedUids };
}
