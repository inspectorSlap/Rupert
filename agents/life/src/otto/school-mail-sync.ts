import { settings as installation } from '../profile/settings';
import { him, his, kid } from '../profile/pronouns';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { lensCall } from '../platform/lens-call';
import { deliver } from '../comms/deliver';
import { CODE } from '../comms/made-by';
import { SignalReader } from '../signals/reader';
import type { SchoolMailMessage } from '../signals/value';
import { getOttoSchedule } from './admin-client';
import { saveEdit } from './change';
import { dropOneOff } from './edits';
import { ottoInUse } from './in-use';
import type { OneOff } from './schedule-ops-v2';
import { getSchoolMailSettings } from './school-mail-settings';
import {
  EXTRACT_TOOL, extractToolFor, gaveUp, betterRead, parseExtraction, composePush,
  unreadFlyers, flyerColumn,
  kioskEntries, readerInput, planItem, planCancels,
  classDaysOf, planNotHisDays, planStrayDays, yearAfterSend, mailForPrompt, withStatedTimes, knownSameAs,
  type Extraction, type ItemOutcome, type KioskEntry, type SchoolItem, type ItemPlan, type GateContext,
} from './school-mail-interpret';

const ET = installation.static.timezone;
const etDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: ET });

const SYSTEM = `You read ONE email from ${installation.childName}'s school or its PTA and list every dated thing in it that changes or adds to a student's school day. ${installation.childName} is in grade {GRADE}{TEACHER}; Otto is the kiosk agent that runs ${kid.his} day.

RULES:
- One item per date. A spirit week with a theme each day is one item per day.
- Dates come only from the email, resolved against its send date using the calendar given. Never guess a date the email doesn't give; leave a vague item out. A date past the calendar with no year stated is the next time that date comes after the send date ("January 19" in a November email is next January).
- dress_up: a color, theme or costume day. bring_item: something to bring or return. no_school: school closed. early_dismissal: a half day or early dismissal (pickup is 1:00 PM; give end only if the email states another time). event: something happening at school that day that the student takes part in (picture day, book fair, field trip, a parade, a class party). Anything else (fundraisers, meetings, newsletters, volunteer asks, family evening events): leave it out, or kind none.
- Food days (pizza day, bagel day, a treat the PTA serves): list each dated one as an event with food set to pizza, bagels or other, and food_special true for a special food day the email announces with its own date or dates (the PTA's Pizza Tuesdays, a one-off PTA pizza date), false for the lunch that repeats every week. A weekly lunch the email gives no dates for ("Pizza every Friday") is not a dated item: leave it out. Code decides which food days reach the kiosk (only special pizza days, never bagels).
- event_name: only when this email gives the same event on more than one day, put the same short name on each of those days (the Holiday Boutique's school-wide Dec 1 and ${installation.childName}'s class's Dec 2 are both "holiday boutique"). Leave it out for anything on one day.
- same_as is an id exactly as listed under ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK, or "new" when the item matches none of them.
- ${installation.operatorName.toUpperCase()}'S KIOSK RULES, when given, override every rule here about what to include or leave out; an item ${his} rules leave out is kind none or left out. A food day ${his} rules leave out may be listed with its food set or left out: code applies ${his} food rules either way.
- ${installation.childName}'s class: an email from a grade-{GRADE} teacher is about ${installation.childName}'s own class. When an email gives a date for ${kid.his} class or grade specifically (${kid.his} teacher's "our class will visit on Wednesday", or grade {GRADE}'s row in a grade-by-grade schedule), set class_day true.{TEACHER_ROW} If ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK lists the same event on other days (a school-wide range), put those entries' ids in not_his_days. A school-wide email that gives a range for something already listed as ${installation.childName}'s class's day: same_as that entry; never treat it as a new date for ${kid.his} class.
- These become whole-day flags on the kiosk, not calendar entries: an item needs its date, never a time. Give at or end only when the email states one.
- audience: all students, only certain grades (list them), or parents_only for adult events.
- label is what a ${installation.kioskReader} reads on the kiosk: short and plain ("Wear green", "Crazy hair day").
- Attached flyers are part of the email. Their text was read from an image, so line breaks and spacing can be off; read it as the flyer's layout. A flyer marked "not read" may hold items you can't see: don't guess them.
- Quote the sentence each item comes from in evidence (from the body or a flyer).
- ALREADY ON ${installation.childName.toUpperCase()}'S KIOSK lists what earlier emails (and ${installation.operatorName}) put there. School emails repeat things as they get closer, and sometimes change them. List every item this email gives as usual, and when one is the same thing as a listed entry (the same event or theme day, even worded differently, even if its date changed), set same_as to that entry's id. When the email says a listed entry is cancelled or no longer happening, put it in cancelled. Never use same_as for a different thing that happens to share a date.
- Answer ONLY by calling extract_school_items. An email with nothing for the school day gets an empty list.`;

export function readerSystem(grade: number, teacher: string): string {
  const t = teacher.trim();
  return SYSTEM
    .split('{TEACHER}').join(t ? `, in ${t}'s class` : '')
    .split('{TEACHER_ROW}').join(t ? ` A schedule that lists classes by teacher gives ${kid.his} class's day on ${t}'s row (a row like "4-${t}" or "${t}"); another teacher's row, even in ${kid.his} grade, is not ${kid.his} class's day.` : '')
    .split('{GRADE}').join(String(grade));
}

export async function extract(m: SchoolMailMessage, grade: number, onKiosk: KioskEntry[], rules: string, teacher = ''): Promise<Extraction> {
  const sent = new Date(m.sentAt);
  const sentDay = etDay(sent);
  const sentStr = sent.toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: ET });
  const user = readerInput({ from: m.from, subject: m.subject, sentStr, sentDay, text: m.text, attachments: m.attachments, onKiosk, rules });
  const tool = extractToolFor(onKiosk);

  const first = await readOnce(m, grade, teacher, rules, user, tool, onKiosk.length, 1);
  if (!gaveUp(first)) return first;
  const second = await readOnce(m, grade, teacher, rules, user, tool, onKiosk.length, 2);
  const kept = betterRead(first, second);
  logger.warn('school-mail: the reader gave up partway; read again', { id: m.id, firstItems: first.items.length, secondItems: second.items.length, secondGaveUp: gaveUp(second) });
  return kept;
}

async function readOnce(m: SchoolMailMessage, grade: number, teacher: string, rules: string, user: string,
                        tool: typeof EXTRACT_TOOL, kioskCount: number, attempt: 1 | 2): Promise<Extraction> {
  const resp = await lensCall('life.otto-school-email-v1', {
    intent: 'otto-school-email',
    billingIntent: 'personal-research',
    model: 'claude-sonnet-5-5',
    system: readerSystem(grade, teacher),
    user,
    tools: [tool as any],
    toolChoice: { type: 'tool', name: tool.name },
    substrate: {
      'grounding.mail_from':     m.fromAddr,
      'grounding.mail_subject':  m.subject,
      'grounding.mail_sent_at':  m.sentAt,
      [installation.childGradeKey]:  String(grade),
      [installation.childTeacherKey]: teacher.trim() || 'not set',
      'grounding.mail_flyers':   flyerColumn(m.attachments),
      'grounding.kiosk_entries': String(kioskCount),
      'grounding.kiosk_rules':   rules || 'none',
      'cohort.mail_sender':      m.fromAddr.split('@')[1] ?? 'unknown',
      'cohort.read_attempt':     String(attempt),
    },
    correlationId: attempt === 1 ? `otto-mail-${m.id}` : `otto-mail-${m.id}-reread`,
    maxTokens: 1500,
  });
  return parseExtraction(resp.content as unknown[]);
}

async function writeItem(item: SchoolItem, plan: Extract<ItemPlan, { act: 'write' }>, entries: KioskEntry[], today: string): Promise<{ outcome: ItemOutcome; entries: KioskEntry[] }> {
  const { oneoff, edit, summary } = plan.write;
  const failed = (reason: string, oneoffId = oneoff.id) => ({ outcome: { date: item.date, kind: item.kind, label: item.label, outcome: 'failed' as const, reason, oneoffId }, entries });
  if (plan.replaces) {
    const r = await undoSchoolMailEntry(plan.replaces.id, { background: true });
    if (!r.ok) return failed(`couldn't take the old "${plan.replaces.label}" off first: ${r.message}`, plan.replaces.id);
    entries = entries.filter(x => x.id !== plan.replaces!.id);
  }
  const saved = await saveEdit(edit, await getOttoSchedule(), 'retry');
  if (saved.state === 'stale') {
    logger.warn('school-mail: schedule conflict, not written', { id: oneoff.id, err: saved.reason });
    return failed(`not written: ${saved.reason}`);
  }
  if (!saved.proof.verified) return failed(saved.proof.reason);
  return {
    outcome: { date: item.date, kind: item.kind, label: item.label, outcome: 'applied', reason: summary, oneoffId: oneoff.id },
    entries: kioskEntries([...saved.oneoffs.filter(o => o.id !== oneoff.id), oneoff], today),
  };
}

async function processOne(m: SchoolMailMessage, grade: number, today: string, rules: string, teacher: string): Promise<ItemOutcome[]> {
  const oneoffs = ((await getOttoSchedule()).oneoffs ?? []) as OneOff[];
  let entries = kioskEntries(oneoffs, today);
  const ex = await extract(m, grade, entries, rules, teacher);
  const sentDay = etDay(new Date(m.sentAt));
  const mail = mailForPrompt(m.text, m.attachments);
  const dated = ex.items.map(i => {
    const { item, dropped } = withStatedTimes({ ...i, date: yearAfterSend(i.date, sentDay) }, mail);
    if (dropped.length) logger.info('school-mail: dropped a time the email does not state', { id: m.id, label: i.label, date: item.date, dropped });
    return item;
  });
  const { items, slips } = knownSameAs(dated, entries);
  if (slips.length) logger.warn('school-mail: same_as names no kiosk entry (dropped)', { id: m.id, slips });
  const { cancelled, reason } = ex;
  const outcomes: ItemOutcome[] = [];
  const ctx: GateContext = { today, grade, classDays: classDaysOf(items, entries, grade) };

  const { remove, skipped } = planCancels(cancelled, entries);
  outcomes.push(...skipped);
  for (const e of remove) {
    const r = await undoSchoolMailEntry(e.id, { background: true });
    outcomes.push({ date: e.date, kind: 'cancel', label: e.label, outcome: r.ok ? 'removed' : 'failed',
      reason: r.ok ? `${e.label}, ${e.date} (cancelled)` : r.message, oneoffId: e.id });
    if (r.ok) entries = entries.filter(x => x.id !== e.id);
  }

  for (const item of items) {
    const plan = planItem(item, ctx, entries);
    if (plan.act === 'skip') {
      outcomes.push(plan.outcome);
      continue;
    }
    const w = await writeItem(item, plan, entries, today);
    outcomes.push(w.outcome);
    entries = w.entries;
    if (w.outcome.outcome !== 'applied') continue;
    for (const e of planNotHisDays(item, ctx, entries, plan.write.oneoff.id)) {
      const r = await undoSchoolMailEntry(e.id, { background: true });
      outcomes.push({ date: e.date, kind: item.kind, label: e.label, outcome: r.ok ? 'removed' : 'failed',
        reason: r.ok ? `${e.label}, ${e.date} (not ${installation.childName}'s class's day)` : r.message, oneoffId: e.id });
      if (r.ok) entries = entries.filter(x => x.id !== e.id);
    }
  }

  for (const e of planStrayDays(items, ctx, entries)) {
    const r = await undoSchoolMailEntry(e.id, { background: true });
    outcomes.push({ date: e.date, kind: 'event', label: e.label, outcome: r.ok ? 'removed' : 'failed',
      reason: r.ok ? `${e.label}, ${e.date} (not ${installation.childName}'s class's day)` : r.message, oneoffId: e.id });
    if (r.ok) entries = entries.filter(x => x.id !== e.id);
  }

  await db.collection(COL.ottoSchoolMailLinks).doc(m.id).set({
    from: m.fromAddr, subject: m.subject, sentAt: m.sentAt, reason, outcomes,
    flyers: (m.attachments ?? []).map(a => ({ filename: a.filename, status: a.status, ...(a.reason ? { reason: a.reason } : {}), chars: a.text?.length ?? 0 })),
    processedAt: admin.firestore.Timestamp.now(),
  });
  const push = composePush(m.subject, outcomes, unreadFlyers(m.attachments));
  if (push) await deliver({ madeBy: CODE, source: 'otto', title: push.title, body: push.body });
  logger.info('school-mail: processed', { id: m.id, subject: m.subject, outcomes: outcomes.map(o => `${o.outcome}:${o.label}@${o.date}`) });
  return outcomes;
}

export interface SchoolMailSyncResult { processed: number; applied: number; removed: number; failed: number; skipped: number; errors: number }

export async function runSchoolMailSync(now = new Date()): Promise<SchoolMailSyncResult> {
  const result: SchoolMailSyncResult = { processed: 0, applied: 0, removed: 0, failed: 0, skipped: 0, errors: 0 };
  const settings = await getSchoolMailSettings();
  if (!settings.enabled || !settings.senders.length) return result;
  const sig = await SignalReader.current('school-mail');
  if (!sig) return result;

  const messages = (sig.value.messages ?? []) as SchoolMailMessage[];
  if (!messages.length || !await ottoInUse()) return result;
  const refs = messages.map(m => db.collection(COL.ottoSchoolMailLinks).doc(m.id));
  const seen = new Set((await db.getAll(...refs)).filter(s => s.exists).map(s => s.id));

  const grade = Number(settings.grade);
  const today = etDay(now);
  for (const m of messages.filter(x => !seen.has(x.id)).reverse()) {
    try {
      const out = await processOne(m, grade, today, settings.rules, settings.teacher);
      result.processed += 1;
      for (const o of out) result[o.outcome] += 1;
    } catch (e: any) {
      result.errors += 1;
      logger.error('school-mail: processOne threw (will retry)', { id: m.id, err: e?.message });
    }
  }
  if (result.processed || result.errors) logger.info('school-mail: sync complete', result);
  return result;
}

export async function undoSchoolMailEntry(oneoffId: string, opts: { background?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  if (!oneoffId.startsWith('mail-')) return { ok: false, message: `"${oneoffId}" is not a school-mail entry (ids start with mail-).` };
  const sched = await getOttoSchedule();
  const entry = ((sched.oneoffs ?? []) as OneOff[]).find(o => o.id === oneoffId);
  if (!entry) return { ok: false, message: `No one-off "${oneoffId}" on Otto's schedule; it may already be gone.` };
  // a note is confirmed gone from the stored schedule; an event, or school coming back, on the day the kiosk shows
  const op = entry.ops?.[0];
  const edit = dropOneOff(entry, entry.kind === 'note' ? undefined
    : op?.op === 'insert' ? { kind: 'absent', date: entry.date, id: op.block?.id, oneoffId: entry.id, label: entry.label }
    : { kind: 'present', date: entry.date, id: 'school', label: 'School' });
  const saved = await saveEdit(edit, sched, opts.background ? 'retry' : 'ask');
  if (saved.state === 'stale') {
    if (opts.background) {
      logger.warn('school-mail: schedule conflict, not removed', { id: oneoffId, err: saved.reason });
      return { ok: false, message: `"${entry.label}" (${entry.date}) was not removed: ${saved.reason}` };
    }
    let now: string;
    try {
      const after = ((await getOttoSchedule()).oneoffs ?? []) as OneOff[];
      now = after.some(o => o.id === oneoffId) ? `"${entry.label}" is still on ${entry.date}` : `"${entry.label}" is no longer on the schedule (the other edit took it off)`;
    } catch (re: any) { now = `could not re-read it (${re?.message ?? 'read failed'})`; }
    return { ok: false, message: `⚠️ Otto's schedule changed while I was removing "${entry.label}" (another edit landed first), so Otto refused it and NOTHING was removed. Tell ${installation.operatorName} the schedule changed under ${him}. I re-read it: ${now}. Ask ${him} before trying again; do not re-send it on your own.` };
  }
  const v = saved.proof;
  if (entry.kind === 'note') {
    return v.verified
      ? { ok: true, message: `Removed the "${entry.label}" day note (${entry.date}). ✓ Verified: it is no longer on Otto's schedule.` }
      : { ok: false, message: `⚠️ Tried to remove "${entry.label}" (${entry.date}), but it isn't confirmed gone: ${v.reason} DO NOT tell ${installation.operatorName} it's undone.` };
  }
  return v.verified
    ? { ok: true, message: `Removed "${entry.label}" (${entry.date}). ✓ Verified on Otto's compiled day: ${v.reason}` }
    : { ok: false, message: `⚠️ Removed "${entry.label}" from the schedule, but the compiled ${entry.date} doesn't confirm it: ${v.reason}. DO NOT tell ${installation.operatorName} it's undone.` };
}

export async function listSchoolMailLedger(limit = 15): Promise<string> {
  const snap = await db.collection(COL.ottoSchoolMailLinks).orderBy('processedAt', 'desc').limit(limit).get();
  if (snap.empty) return 'No school email processed yet.';
  return snap.docs.map(d => {
    const x = d.data();
    const items = (x.outcomes ?? []).map((o: ItemOutcome) => `   - ${o.outcome}: ${o.label} ${o.date}${o.oneoffId ? ` (id:${o.oneoffId})` : ''}${o.outcome !== 'applied' ? ` — ${o.reason}` : ''}`).join('\n');
    const flyers = (x.flyers ?? []).map((f: any) => `   - flyer "${f.filename}": ${f.status === 'read' ? `read (${f.chars} chars)` : `NOT read, ${f.reason ?? f.status}`}`).join('\n');
    return `• ${x.sentAt?.slice(0, 10)} ${x.from}: "${x.subject}"\n${items || '   (nothing for the school day)'}${flyers ? `\n${flyers}` : ''}`;
  }).join('\n');
}
