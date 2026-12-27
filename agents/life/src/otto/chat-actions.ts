import { settings as installation } from '../profile/settings';
import { agree, he, him } from '../profile/pronouns';
import { getOttoSchedule, type OttoScheduleV2 } from './admin-client';
import { saveEdit } from './change';
import { notesOn, planEdit, type Edit, type EditRequest } from './edits';
import { blockTargetId, summarizeV2, withWeekday, type Occurrence, type OneOff } from './schedule-ops-v2';
import { ottoActionGrounding, type OttoVerification } from './verify';

/** What Rupert's chat tools ask of Otto, and what he may then say about it. The changes themselves are edits.ts and change.ts. */
export interface OttoActionResult { message: string; grounding: Record<string, string>; }

const oneOffsOf = (s: OttoScheduleV2): OneOff[] => (Array.isArray(s.oneoffs) ? s.oneoffs : []) as OneOff[];
const notDone = (kind: string, message: string): OttoActionResult => ({ message, grounding: ottoActionGrounding(kind, false, null) });

function dateDigest(s: OttoScheduleV2, date: string): string {
  const ones = oneOffsOf(s).filter(o => o.date === date).map(o => `"${o.label}" (id:${o.id})`);
  const occ = ((s.occurrences ?? []) as Occurrence[]).filter(o => o.date === date).map(o => `${o.fixtureId}${o.at ? ` @ ${o.at}` : ''}${o.skip ? ' [SKIP]' : ''}`);
  return `${withWeekday(date)} now has ${[...ones, ...occ].join(', ') || 'no one-off changes, notes or moved activities'}`;
}

async function staleEdit(kind: string, what: string, describeNow: (fresh: OttoScheduleV2) => string): Promise<OttoActionResult> {
  let now: string;
  try { now = describeNow(await getOttoSchedule()); }
  catch (e: any) { now = `(could not re-read it: ${e?.message ?? 'read failed'})`; }
  const v: OttoVerification = { verified: false, reason: 'Otto refused the write as stale: the schedule changed after it was read. Nothing was saved.', observed: now };
  return {
    message: `⚠️ Otto's schedule changed while I was making this change (another edit landed first), so Otto refused it and NOTHING was saved: ${what} is not on the kiosk. Tell ${installation.operatorName} the schedule changed under ${him}. I re-read it: ${now}. Ask ${him} whether ${he()} still ${agree('wants')} the change before trying again; do not re-send it on your own.`,
    grounding: ottoActionGrounding(kind, false, v),
  };
}

/** Where the proof was read: the day the kiosk compiles, or the stored schedule its day notes come from. */
const PROOF = {
  compiled: { from: "Otto's compiled day", seen: 'Compiled day' },
  stored: { from: "Otto's stored schedule (the kiosk's day-note lane)", seen: 'Stored notes' },
};

export function composeOttoMsg(applyMessage: string, v: OttoVerification, proof: keyof typeof PROOF = 'compiled'): string {
  return v.verified
    ? `${applyMessage} ✓ Verified on ${PROOF[proof].from}: ${v.reason} Safe to tell ${installation.operatorName} it's set.`
    : `⚠️ Wrote the change to Otto, but it did NOT take effect: ${v.reason} DO NOT tell ${installation.operatorName} it's done — report that the change failed to reach the live kiosk schedule and that you're flagging the problem. (${PROOF[proof].seen}: ${v.observed})`;
}

interface Say { kind: string; what: string; done: string; proof?: keyof typeof PROOF; describeNow: (fresh: OttoScheduleV2) => string }

async function make(edit: Edit, sched: OttoScheduleV2, { kind, what, done, proof, describeNow }: Say): Promise<OttoActionResult> {
  const r = await saveEdit(edit, sched, 'ask');
  if (r.state === 'stale') return staleEdit(kind, what, describeNow);
  return { message: composeOttoMsg(done, r.proof, proof), grounding: ottoActionGrounding(kind, true, r.proof) };
}

export async function handleOttoGetSchedule(): Promise<string> {
  return summarizeV2(await getOttoSchedule());
}

export async function handleOttoSetDay(input: any): Promise<OttoActionResult> {
  const date = String(input.date ?? '');
  const effect = String(input.effect ?? '');
  if (effect === 'note') return handleOttoSetNote(input);
  if (effect === 'remove_note') return handleOttoRemoveNote(input);
  const sched = await getOttoSchedule();

  let request: EditRequest;
  if (effect === 'day_off') request = { kind: 'day_off', date };
  else if (effect === 'half_day') request = { kind: 'half_day', date, start: input.start, end: input.end };
  else if (effect === 'add') request = { kind: 'add', date, label: input.label, at: input.at, detail: input.detail };
  else if (effect === 'cancel') {
    const id = input.id
      ? blockTargetId(oneOffsOf(sched), date, String(input.id))
      : (sched.fixtures ?? []).find((f: any) => String(f.label ?? '').toLowerCase() === String(input.label ?? '').toLowerCase())?.id;
    if (!id) return notDone('cancel', `No fixture/activity matching "${input.label ?? input.id ?? ''}" — call otto_get_schedule for exact ids.`);
    request = { kind: 'cancel', date, id: String(id), label: input.label };
  } else return notDone('set_day', `Unknown effect "${effect}". Use day_off | half_day | cancel | add | note | remove_note.`);

  let edit: Edit;
  try { edit = planEdit(request, sched); }
  catch (e: any) { return notDone(`set_day:${effect}`, `Couldn't build that change: ${e?.message ?? 'invalid input'}`); }
  return make(edit, sched, { kind: `set_day:${effect}`, what: edit.name, done: edit.oneoff?.label ?? `Cancel ${edit.name}.`, describeNow: fresh => dateDigest(fresh, date) });
}

export async function handleOttoSetOccurrence(input: any): Promise<OttoActionResult> {
  const sched = await getOttoSchedule();
  const date = String(input.date ?? ''), fixtureId = String(input.fixtureId ?? '');
  let edit: Edit;
  try { edit = planEdit({ kind: 'occurrence', date, fixtureId, at: input.at, skip: input.skip }, sched); }
  catch (e: any) { return notDone('set_occurrence', `Couldn't set that occurrence: ${e?.message ?? 'invalid input'}`); }
  const { at, skip } = edit.occurrence!;
  const label = (sched.fixtures ?? []).find(f => f.id === fixtureId)?.label ?? fixtureId;
  return make(edit, sched, {
    kind: 'set_occurrence', what: edit.name, describeNow: fresh => dateDigest(fresh, date),
    done: skip ? `Marked ${label} skipped on ${date}.` : `Set ${label} on ${date}${at ? ' at ' + at : ''}.`,
  });
}

export async function handleOttoSetWindows(input: any): Promise<OttoActionResult> {
  const frame = input.frame === 'open' ? 'open' : 'school';
  const time = (v: unknown) => typeof v === 'string' ? v : undefined;
  const sched = await getOttoSchedule();
  let edit: Edit;
  try { edit = planEdit({ kind: 'frame', frame, wake: time(input.wake), sleep: time(input.sleep) }, sched); }
  catch (e: any) { return notDone('set_windows', `Couldn't set those times: ${e?.message ?? 'invalid input'}`); }
  return make(edit, sched, {
    kind: 'set_windows', what: `${edit.name}'s new wake/sleep`, done: `Set ${edit.name} windows.`,
    describeNow: fresh => {
      const fr = fresh.baseline?.frames?.[frame] ?? {};
      return `the ${frame} frame is wake ${fr.wake ?? '?'}, sleep ${fr.sleep ?? '?'}`;
    },
  });
}

export async function handleOttoSetNote(input: any): Promise<OttoActionResult> {
  let edit: Edit;
  try { edit = planEdit({ kind: 'note', date: String(input.date ?? ''), label: String(input.label ?? ''), scope: input.scope === 'week' ? 'week' : 'day' }); }
  catch (e: any) { return notDone('set_day:note', `Couldn't build that note: ${e?.message ?? 'invalid input'}`); }
  const note = edit.oneoff!;
  return make(edit, await getOttoSchedule(), {
    kind: 'set_day:note', proof: 'stored', what: `the day note ${edit.name}`, describeNow: fresh => notesOn(oneOffsOf(fresh), note.date),
    done: `Added the day note "${note.label}" (${note.date}${note.scope === 'week' ? ', shown all week' : ''}; id ${note.id}).`,
  });
}

export async function handleOttoRemoveNote(input: any): Promise<OttoActionResult> {
  const id = String(input.id ?? '').trim();
  const kind = 'set_day:remove_note';
  if (!id) return notDone(kind, 'remove_note needs the note\'s id — call otto_get_schedule for it.');
  if (id.startsWith('mail-')) return notDone(kind, `"${id}" came from school mail — remove it with school_mail action 'undo' so the school-mail record stays straight.`);

  const sched = await getOttoSchedule();
  const entry = oneOffsOf(sched).find(o => o.id === id);
  if (!entry) return notDone(kind, `No one-off "${id}" on Otto's schedule; it may already be gone. Call otto_get_schedule for the exact id.`);
  if (entry.kind !== 'note') return notDone(kind, `"${id}" is a timed entry, not a day note — remove it with effect 'cancel'.`);
  const edit = planEdit({ kind: 'remove', id }, sched);
  return make(edit, sched, {
    kind, proof: 'stored', what: `the removal of ${edit.name}`, describeNow: fresh => notesOn(oneOffsOf(fresh), entry.date),
    done: `Removed the day note ${edit.name}.`,
  });
}
