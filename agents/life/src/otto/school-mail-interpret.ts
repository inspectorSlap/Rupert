import { settings as installation } from '../profile/settings';
import { his, kid } from '../profile/pronouns';
import { fmtDay, planEdit, type Edit, type EditRequest } from './edits';
import { slugify, type OneOff } from './schedule-ops-v2';
import type { SchoolMailAttachment } from '../signals/value';
import { strictTool } from '../platform/strict-tools';

export const ITEM_KINDS = ['dress_up', 'bring_item', 'no_school', 'early_dismissal', 'event', 'none'] as const;
export type ItemKind = typeof ITEM_KINDS[number];

export const FOODS = ['pizza', 'bagels', 'other'] as const;
export type Food = typeof FOODS[number];

export interface SchoolItem {
  date: string;
  kind: ItemKind;
  label: string;
  detail?: string;
  audience: 'all' | 'grades' | 'parents_only';
  grades?: number[];
  at?: string;
  end?: string;
  evidence: string;
  sameAs?: string;
  food?: Food;
  foodSpecial?: boolean;
  classDay?: boolean;
  notHisDays?: string[];
  event?: string;
}

export const CLASS_PREFIX = 'mail-class-';

export const HALF_DAY_END = '13:00';

function fmtLabelTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const EXTRACT_TOOL = strictTool({
  name: 'extract_school_items',
  description: "List every dated thing in this school email that changes or adds to a child's school day. One item per date (a five-day spirit week is five items). Return an empty list if there is none.",
  input_schema: {
    type: 'object' as const,
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            date:     { type: 'string', description: 'YYYY-MM-DD, from the calendar given. Only dates the email states or plainly implies ("this Friday" relative to the send date).' },
            kind:     { type: 'string', enum: [...ITEM_KINDS], description: 'dress_up: a theme or color day (wear green, pajama day, a spirit-week theme). bring_item: bring or return something (a can, a form, a costume). no_school: school closed. early_dismissal: a half day or early dismissal (pickup is 1:00 PM unless the email states another time; give end only if it does). event: something happening at school that day that the child takes part in (picture day, book fair, field trip, a parade, a class party, a food day); no time needed. none: anything else.' },
            food:     { type: 'string', enum: [...FOODS, 'none'], description: 'Is this a food day (a lunch or treat the school or PTA serves or families order ahead, including the regular school-lunch pizza)? pizza, bagels, other (another food), or none (not a food day).' },
            food_special: { type: 'boolean', description: "Always answer. true only for a special food day the email announces with its own dates (the PTA's \"Pizza Tuesday dates: January 19, March 30, May 11\"); false for the regular school lunch that repeats every week (every-Friday pizza) and for anything that is not a food day." },
            event_name: { type: 'string', description: `Only when this email gives the same event on more than one day: the same short name on each of those days (\"holiday boutique\" on both its Dec 1 and Dec 2 items, even when one is ${installation.childName}'s class's day). Leave out for anything that is on one day only.` },
            class_day:{ type: 'boolean', description: `Always answer. true only when the email gives this date for ${installation.childName}'s own class or grade specifically (${kid.his} grade's teacher writing about their class, or ${kid.his} grade's row in a grade-by-grade schedule), as opposed to a date or range for the whole school.` },
            not_his_days: { type: 'array', items: { type: 'string' }, description: `Always answer; an empty list unless class_day. For a class_day item: ids of entries under ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK for this same event on other days, which this email shows are not ${kid.his} class's day (e.g. the school-wide book fair days other than ${kid.his} class's).` },
            label:    { type: 'string', description: `Short kiosk text a ${installation.kioskReader} reads, e.g. "Wear green", "Pajama day", "Bring a canned good". Max 40 characters.` },
            detail:   { type: 'string', description: 'Optional one line from the email (why, or what exactly).' },
            audience: { type: 'string', enum: ['all', 'grades', 'parents_only'], description: 'all: every student. grades: only the grades listed in grades. parents_only: for parents or adults (meetings, volunteer asks), not the child.' },
            grades:   { type: 'array', items: { type: 'number' }, description: 'audience=grades only: the grade numbers named (0 = kindergarten).' },
            at:       { type: 'string', description: 'event only, and only if the email states it: start time HH:mm, 24-hour. Leave out otherwise; it is not needed.' },
            end:      { type: 'string', description: 'early_dismissal only, and only if the email states it: dismissal time HH:mm, 24-hour.' },
            evidence: { type: 'string', description: 'The sentence from the email this item comes from, quoted.' },
            same_as:  { type: 'string', description: `If this is the same thing as an entry under ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK (the same event or theme day, even worded differently, even if its date changed), that entry's id. Leave out for anything new.` },
          },
          required: ['date', 'kind', 'label', 'audience', 'evidence', 'food', 'food_special', 'class_day', 'not_his_days'],
        },
      },
      cancelled: {
        type: 'array',
        description: `Entries under ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK that this email says are cancelled or no longer happening. A changed date is NOT a cancel: list the item with its new date and same_as instead.`,
        items: {
          type: 'object',
          properties: {
            id:       { type: 'string', description: 'The kiosk entry id.' },
            evidence: { type: 'string', description: 'The sentence saying it is cancelled, quoted.' },
          },
          required: ['id', 'evidence'],
        },
      },
      reason: { type: 'string', description: 'One sentence: what the email is about, and why it has these items (or none).' },
    },
    required: ['items', 'reason'],
  },
});

export const NEW_ITEM = 'new';

export function extractToolFor(entries: KioskEntry[]): typeof EXTRACT_TOOL {
  const tool = JSON.parse(JSON.stringify(EXTRACT_TOOL));
  const ids = [...new Set(entries.map(e => e.id))];
  const props = tool.input_schema.properties;
  const item = props.items.items;
  if (!ids.length) {
    delete item.properties.same_as;
    item.properties.not_his_days.description = 'Always answer: an empty list (nothing is on the kiosk yet).';
    delete props.cancelled;
    return tool;
  }
  item.properties.same_as = { ...item.properties.same_as, enum: [...ids, NEW_ITEM],
    description: `${item.properties.same_as.description} "${NEW_ITEM}" when it matches no listed entry.` };
  item.properties.not_his_days.items = { type: 'string', enum: ids };
  props.cancelled.items.properties.id = { ...props.cancelled.items.properties.id, enum: ids };
  return tool;
}

export interface Extraction { items: SchoolItem[]; cancelled: { id: string; evidence: string }[]; reason: string }

export function parseExtraction(content: unknown[]): Extraction {
  const block = (content ?? []).find((b: any) => b?.type === 'tool_use' && b?.name === EXTRACT_TOOL.name) as any;
  if (!block) throw new Error('extractor returned no extract_school_items call');
  const raw = Array.isArray(block.input?.items) ? block.input.items : [];
  const items: SchoolItem[] = [];
  for (const r of raw) {
    if (!r || !(ITEM_KINDS as readonly string[]).includes(r.kind)) continue;
    const label = String(r.label ?? '').trim().slice(0, 40);
    if (!label) continue;
    items.push({
      date: String(r.date ?? ''), kind: r.kind, label,
      ...(r.detail ? { detail: String(r.detail).slice(0, 160) } : {}),
      audience: ['all', 'grades', 'parents_only'].includes(r.audience) ? r.audience : 'all',
      ...(Array.isArray(r.grades) ? { grades: r.grades.map(Number).filter((n: number) => Number.isInteger(n)) } : {}),
      ...(r.at ? { at: String(r.at) } : {}),
      ...(r.end ? { end: String(r.end) } : {}),
      evidence: String(r.evidence ?? '').slice(0, 300),
      ...(r.same_as && String(r.same_as).trim() !== NEW_ITEM ? { sameAs: String(r.same_as).trim() } : {}),
      ...((FOODS as readonly string[]).includes(r.food) ? { food: r.food as Food } : {}),
      ...(r.food_special === true ? { foodSpecial: true } : {}),
      ...(r.class_day === true ? { classDay: true } : {}),
      ...(Array.isArray(r.not_his_days) && r.not_his_days.length ? { notHisDays: r.not_his_days.map((x: unknown) => String(x).trim()).filter(Boolean) } : {}),
      ...(eventKey(r.event_name) ? { event: eventKey(r.event_name) } : {}),
    });
  }
  const cancelled = (Array.isArray(block.input?.cancelled) ? block.input.cancelled : [])
    .filter((c: any) => c && typeof c.id === 'string' && c.id.trim())
    .map((c: any) => ({ id: String(c.id).trim(), evidence: String(c.evidence ?? '').slice(0, 300) }));
  return { items, cancelled, reason: realReason(block.input?.reason) };
}

export function knownSameAs(items: SchoolItem[], entries: KioskEntry[]): { items: SchoolItem[]; slips: string[] } {
  const ids = new Set(entries.map(e => e.id));
  const slips: string[] = [];
  const out = items.map(it => {
    if (!it.sameAs || ids.has(it.sameAs)) return it;
    slips.push(it.sameAs);
    const { sameAs: _drop, ...rest } = it;
    return rest;
  });
  return { items: out, slips };
}

export function eventKey(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60) : '';
}

export const NO_REASON = 'the reader gave no reason';
export function realReason(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  return !s || /^(placeholder|tbd|todo|n\/?a|none|reason|x|-+|\.+)$/i.test(s) ? NO_REASON : s;
}

export function gaveUp(ex: Extraction): boolean {
  return ex.reason === NO_REASON;
}

export function betterRead(first: Extraction, second: Extraction): Extraction {
  if (!gaveUp(second)) return second;
  return second.items.length > first.items.length ? second : first;
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function calendarLines(from: string, days = 42): string {
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    out.push(`${new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${d}`);
  }
  return out.join(', ');
}

export const PAST_SEND_DAYS = 60;
export function yearAfterSend(date: string, sentDay: string): string {
  if (!DAY.test(date) || !DAY.test(sentDay) || date >= addDays(sentDay, -PAST_SEND_DAYS)) return date;
  const next = `${Number(date.slice(0, 4)) + 1}${date.slice(4)}`;
  return next.endsWith('-02-29') && new Date(`${next}T12:00:00Z`).getUTCMonth() !== 1 ? date : next;
}

export interface GateContext {
  today: string;
  grade: number;

  classDays?: ReadonlyMap<string, ClassDay>;
}

export interface ClassDay { date: string; label: string }

export function isClassDay(item: SchoolItem, grade: number): boolean {
  return item.classDay === true || (item.audience === 'grades' && (item.grades ?? []).includes(grade));
}

export function classDaysOf(items: SchoolItem[], entries: KioskEntry[], grade: number): Map<string, ClassDay> {
  const out = new Map<string, ClassDay>();
  for (const it of items) {
    if (!it.event) continue;
    const same = it.sameAs ? entries.find(e => e.id === it.sameAs) : undefined;
    if (same?.classDay) out.set(it.event, { date: same.date, label: same.label });
    else if (isClassDay(it, grade) && DAY.test(it.date) && !out.has(it.event)) out.set(it.event, { date: it.date, label: it.label });
  }
  return out;
}

export function notHisClassDay(item: SchoolItem, ctx: GateContext): ClassDay | null {
  if (!item.event || isClassDay(item, ctx.grade)) return null;
  const cd = ctx.classDays?.get(item.event);
  return cd && cd.date !== item.date ? cd : null;
}

export function foodSkip(item: SchoolItem): string | null {
  if (item.food && installation.excludeFood[item.food]) return installation.excludeFood[item.food];
  if (item.food && installation.specialOnlyFood[item.food] && !item.foodSpecial) return installation.specialOnlyFood[item.food];
  return null;
}

export interface PlannedWrite {
  item: SchoolItem;
  oneoff: OneOff;
  edit: Edit;
  summary: string;
}

export type Gate = { ok: true; write: PlannedWrite } | { ok: false; reason: string };

export function gateItem(item: SchoolItem, ctx: GateContext): Gate {
  if (item.kind === 'none') return { ok: false, reason: 'not a change to the school day' };
  if (!DAY.test(item.date)) return { ok: false, reason: `no usable date ("${item.date}")` };
  if (item.date < ctx.today) return { ok: false, reason: 'already past' };
  if (item.audience === 'parents_only') return { ok: false, reason: `for parents, not ${installation.childName}` };
  if (item.audience === 'grades' && !(item.grades ?? []).includes(ctx.grade)) {
    return { ok: false, reason: `for grade ${(item.grades ?? []).join('/') || '?'}, not ${installation.childName}'s (${ctx.grade})` };
  }
  const food = foodSkip(item);
  if (food) return { ok: false, reason: food };

  const date = item.date;
  const write = (request: EditRequest, id: string, summary: string): Gate => {
    const edit = planEdit(request, {}, { id, label: item.label });
    return { ok: true, write: { item, edit, oneoff: edit.oneoff!, summary: `${summary}, ${fmtDay(date)}` } };
  };
  switch (item.kind) {
    case 'dress_up':
    case 'bring_item':
    case 'event':
      return write({ kind: 'note', date, label: item.label }, `${isClassDay(item, ctx.grade) ? CLASS_PREFIX : 'mail-'}${slugify(item.label)}-${date}`, item.label);
    case 'no_school':
      return write({ kind: 'day_off', date }, `mail-day-off-${date}`, 'No school');
    case 'early_dismissal': {
      const end = item.end && HHMM.test(item.end) ? item.end : HALF_DAY_END;
      return write({ kind: 'half_day', date, end }, `mail-half-day-${date}`, `Half day, ${fmtLabelTime(end)} pickup`);
    }
  }
}

export type KioskWhat = 'note' | 'no school' | 'half day' | 'event';

export interface KioskEntry {
  id: string; date: string; label: string; what: KioskWhat;
  fromMail: boolean;
  classDay: boolean;
}

function whatOf(o: OneOff): KioskWhat {
  if (o.kind === 'note') return 'note';
  const op: any = o.ops?.[0];
  if (op?.op === 'setFrame') return 'no school';
  if (op?.op === 'adjustSchool') return 'half day';
  return 'event';
}

export function kioskEntries(oneoffs: OneOff[], today: string, max = 80): KioskEntry[] {
  return (oneoffs ?? [])
    .filter(o => typeof o.date === 'string' && o.date >= today && (o.id.startsWith('mail-') || o.kind === 'note'))
    .map(o => ({ id: o.id, date: o.date, label: o.label, what: whatOf(o), fromMail: o.id.startsWith('mail-'), classDay: o.id.startsWith(CLASS_PREFIX) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .slice(0, max);
}

export function kioskLines(entries: KioskEntry[]): string {
  if (!entries.length) return '(nothing yet)';
  return entries.map(e => `- id: ${e.id} | ${fmtDay(e.date)} (${e.date}) | ${e.what} | "${e.label}"${e.classDay ? ` (${installation.childName}'s class's day)` : ''}${e.fromMail ? '' : ` (added by ${installation.operatorName})`}`).join('\n');
}

export function readerInput(x: {
  from: string; subject: string; sentStr: string; sentDay: string; text: string;
  attachments?: SchoolMailAttachment[]; onKiosk: KioskEntry[]; rules: string;
}): string {
  return [
    ...(x.rules ? [`${installation.operatorName.toUpperCase()}'S KIOSK RULES (${his} words; they win over the general rules):`, x.rules, ''] : []),
    `From: ${x.from}`,
    `Subject: ${x.subject}`,
    `Sent: ${x.sentStr} ${installation.timeZoneLabel}`,
    `Calendar from the send date: ${calendarLines(x.sentDay)}`,
    '',
    'EMAIL:',
    mailForPrompt(x.text, x.attachments),
    '',
    `ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK (upcoming):`,
    kioskLines(x.onKiosk),
  ].join('\n');
}

export type ItemPlan =
  | { act: 'skip'; outcome: ItemOutcome }
  | { act: 'write'; write: PlannedWrite; replaces?: KioskEntry };

export function planItem(item: SchoolItem, ctx: GateContext, entries: KioskEntry[]): ItemPlan {
  const skip = (reason: string): ItemPlan => ({ act: 'skip', outcome: { date: item.date, kind: item.kind, label: item.label, outcome: 'skipped', reason } });
  const g = gateItem(item, ctx);
  if (!g.ok) return skip(g.reason);
  const write = g.write;
  const theirs = notHisClassDay(item, ctx);
  if (theirs) return skip(`${installation.childName}'s class goes on ${fmtDay(theirs.date)} ("${theirs.label}")`);
  const same = item.sameAs ? entries.find(e => e.id === item.sameAs) : undefined;
  const classDay = isClassDay(item, ctx.grade);
  if (same?.classDay && !classDay && same.date !== item.date) return skip(`${installation.childName}'s class goes on ${fmtDay(same.date)} ("${same.label}")`);
  if (same) {
    const unchanged = same.date === item.date && same.what === whatOf(write.oneoff) && (same.classDay || !classDay || !same.fromMail);
    if (unchanged) return skip(`already on the kiosk as "${same.label}" (${same.id})`);
    if (same.fromMail) {
      const was = same.date === item.date ? `was ${same.what}` : `moved from ${fmtDay(same.date)}`;
      return { act: 'write', write: { ...write, summary: `${write.summary} (${was})` }, replaces: same };
    }
    return { act: 'write', write: { ...write, summary: `${write.summary} (your "${same.label}" on ${fmtDay(same.date)} is left as is)` } };
  }
  const existing = entries.find(e => e.id === write.oneoff.id);
  if (existing) return skip(`already on the kiosk as "${existing.label}" (${existing.id})`);
  return { act: 'write', write };
}

export function sameWriteDays(id: string, entries: KioskEntry[]): KioskEntry[] {
  const stem = id.replace(/\d{4}-\d{2}-\d{2}$/, '');
  if (stem === id || !id.startsWith('mail-')) return [];
  return entries.filter(e => e.id !== id && e.id.startsWith(stem) && DAY.test(e.id.slice(stem.length)));
}

export function planNotHisDays(item: SchoolItem, ctx: GateContext, entries: KioskEntry[], keepId: string): KioskEntry[] {
  if (!isClassDay(item, ctx.grade)) return [];
  const ids = new Set(item.notHisDays ?? []);
  const same = item.sameAs ? entries.find(e => e.id === item.sameAs) ?? { id: item.sameAs } as KioskEntry : undefined;
  if (same && !same.classDay) for (const e of sameWriteDays(same.id, entries)) ids.add(e.id);
  return entries.filter(e => ids.has(e.id) && e.fromMail && !e.classDay && e.id !== keepId && e.id !== item.sameAs);
}

export function planStrayDays(items: SchoolItem[], ctx: GateContext, entries: KioskEntry[]): KioskEntry[] {
  const ids = new Set<string>();
  for (const it of items) {
    const cd = notHisClassDay(it, ctx);
    if (!cd || !it.sameAs) continue;
    const e = entries.find(x => x.id === it.sameAs);
    if (e && e.fromMail && !e.classDay && e.date !== cd.date) ids.add(e.id);
  }
  return entries.filter(e => ids.has(e.id));
}

export function planCancels(cancelled: { id: string; evidence: string }[], entries: KioskEntry[]): { remove: KioskEntry[]; skipped: ItemOutcome[] } {
  const remove: KioskEntry[] = [];
  const skipped: ItemOutcome[] = [];
  for (const c of cancelled ?? []) {
    const e = entries.find(x => x.id === c.id);
    if (!e) { skipped.push({ date: '', kind: 'cancel', label: c.id, outcome: 'skipped', reason: 'cancel names nothing on the kiosk' }); continue; }
    if (!e.fromMail) { skipped.push({ date: e.date, kind: 'cancel', label: e.label, outcome: 'skipped', reason: `cancelled in the email, but it is your own entry, so it was left for you` }); continue; }
    if (!remove.some(r => r.id === e.id)) remove.push(e);
  }
  return { remove, skipped };
}

export interface ItemOutcome {
  date: string; kind: ItemKind | 'cancel'; label: string;
  outcome: 'applied' | 'removed' | 'skipped' | 'failed';
  reason: string;
  oneoffId?: string;
}

export function mailForPrompt(text: string, attachments: SchoolMailAttachment[] = []): string {
  const parts = [text || '(no text in the email body)'];
  for (const a of attachments) {
    parts.push(a.status === 'read'
      ? `\nATTACHED FLYER "${a.filename}" (text read from the image; line breaks and spacing may be off):\n${a.text ?? ''}`
      : `\nATTACHED FLYER "${a.filename}": not read (${a.reason ?? a.status}).`);
  }
  return parts.join('\n');
}

export function timeStated(hhmm: string, mail: string): boolean {
  const m = HHMM.exec(hhmm);
  if (!m) return false;
  const [h, min] = hhmm.split(':').map(Number);
  const h12 = ((h + 11) % 12) + 1;
  const mm = String(min).padStart(2, '0');
  const ampm = h < 12 ? 'a\\.?\\s?m\\.?' : 'p\\.?\\s?m\\.?';
  const forms = [
    `(?<![\\d:])${h12}:${mm}(?!\\d)`,
    `(?<![\\d:])${String(h).padStart(2, '0')}:${mm}(?!\\d)`,
    ...(min === 0 ? [`(?<![\\d:])${h12}\\s?${ampm}`] : []),
    ...(h === 12 && min === 0 ? ['\\bnoon\\b'] : []),
  ];
  return forms.some(f => new RegExp(f, 'i').test(mail));
}

export function withStatedTimes(item: SchoolItem, mail: string): { item: SchoolItem; dropped: string[] } {
  const dropped: string[] = [];
  const out: SchoolItem = { ...item };
  for (const k of ['at', 'end'] as const) {
    const t = out[k];
    if (t !== undefined && !timeStated(t, mail)) { dropped.push(`${k} ${t}`); delete out[k]; }
  }
  return { item: out, dropped };
}

export function unreadFlyers(attachments: SchoolMailAttachment[] = []): { filename: string; reason: string }[] {
  return attachments.filter(a => a.status !== 'read').map(a => ({ filename: a.filename, reason: a.reason ?? a.status }));
}

export function flyerColumn(attachments: SchoolMailAttachment[] = []): string {
  return attachments.length ? attachments.map(a => `${a.filename}:${a.status}`).join('; ') : 'none';
}

export function composePush(subject: string, outcomes: ItemOutcome[], unread: { filename: string; reason: string }[] = []): { title: string; body: string } | null {
  const applied = outcomes.filter(o => o.outcome === 'applied');
  const removed = outcomes.filter(o => o.outcome === 'removed');
  const failed = outcomes.filter(o => o.outcome === 'failed');
  const yours = outcomes.filter(o => o.kind === 'cancel' && o.outcome === 'skipped' && o.reason.includes('your own entry'));
  if (!applied.length && !removed.length && !failed.length && !unread.length && !yours.length) return null;
  const lines: string[] = [];
  if (applied.length) lines.push(`On ${installation.childName}'s kiosk ✓: ${applied.map(o => o.reason).join('; ')}.`);
  if (removed.length) lines.push(`Taken off the kiosk ✓: ${removed.map(o => o.reason).join('; ')}.`);
  if (yours.length) lines.push(`The email cancels ${yours.map(o => `"${o.label}"`).join(', ')}, which you added; I left ${yours.length > 1 ? 'them' : 'it'} for you.`);
  if (failed.length) lines.push(`Did NOT reach the kiosk: ${failed.map(o => `${o.label} (${o.reason})`).join('; ')}.`);
  if (unread.length) lines.push(`Couldn't read the attached ${unread.map(u => `"${u.filename}" (${u.reason})`).join(', ')}; check ${unread.length > 1 ? 'them' : 'it'} yourself.`);
  lines.push(applied.length || removed.length || failed.length ? `From "${subject.slice(0, 80)}". Ask me to undo any of it.` : `From "${subject.slice(0, 80)}".`);
  return { title: failed.length || unread.length ? 'Otto · school email, check this' : 'Otto · school email ✓', body: lines.join(' ') };
}
