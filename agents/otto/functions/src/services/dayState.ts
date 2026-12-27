/**
 * Schedule v2 runtime HIL core — the write path behind the markDone / setChoice
 * callables. Pure (db, input, now) so it's emulator-testable; the callable boundary
 * (callables/markDone.ts, callables/setChoice.ts) handles auth + transport.
 *
 * Both ops merge into `dayState/{YYYY-MM-DD}` (the device is read-only in rules). They
 * VALIDATE against a live compile of that date so the device can only mark a genuinely
 * self-markable block done, or flip an ordering that is actually ambiguous today — the
 * kiosk holds no policy (prime directive #1). The kiosk reads today's doc back and
 * feeds done/choices into compileDay for an instant reflow.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  COLLECTIONS,
  type AwardTokensInput,
  type DayStateDoc,
  type MarkDoneInput,
  type SetChoiceInput,
  type SetHoldInput,
  type SkipBlockInput,
} from '../lib/types';
import { ServiceError } from '../lib/errors';
import { compileDay, insertedBlockId } from '../lib/scheduleV2/compile';
import type { Baseline, Fixture, Occurrence, OneOff } from '../lib/scheduleV2/types';
import { readScheduleSource } from './scheduleSource';

interface ScheduleV2Source {
  baseline: Baseline;
  fixtures: Fixture[];
  occurrences: Occurrence[];
  oneoffs: OneOff[];
}

/** "YYYY-MM-DD" → a local Date (midnight). Only Y/M/D matter to the resolver. */
function parseDate(date: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new ServiceError('invalid-argument', `Bad date "${date}" (want YYYY-MM-DD).`);
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    throw new ServiceError('invalid-argument', `Bad date "${date}".`);
  }
  return dt;
}

/** Load the v2 source doc the resolver compiles from. */
async function loadSchedule(db: Firestore): Promise<ScheduleV2Source> {
  const snap = await db.collection(COLLECTIONS.scheduleV2).doc('current').get();
  const d = snap.data();
  if (!d?.baseline) {
    throw new ServiceError('failed-precondition', 'Schedule v2 is not configured (scheduleV2/current).');
  }
  return {
    baseline: d.baseline as Baseline,
    fixtures: (d.fixtures ?? []) as Fixture[],
    occurrences: (d.occurrences ?? []) as Occurrence[],
    oneoffs: (d.oneoffs ?? []) as OneOff[],
  };
}

/** Skips take precedence for legacy rows containing both outcomes. */
function outcomeIds(input: unknown): string[] {
  return Array.isArray(input) ? [...new Set(input.filter((id): id is string => typeof id === 'string' && !!id))] : [];
}

export function normalizeDayState(d: DayStateDoc | undefined): Omit<DayStateResult, 'ok'> {
  const skipped = outcomeIds(d?.skipped);
  const notCompleted = new Set(skipped);
  return {
    done: outcomeIds(d?.done).filter(id => !notCompleted.has(id)),
    choices: d?.choices ?? {},
    skipped,
    held: d?.held ?? false,
    tokens: d?.tokens ?? 0,
    heldBlockId: d?.heldBlockId ?? null,
  };
}
export interface DayStateResult {
  ok: true;
  done: string[];
  choices: Record<string, 'before' | 'after'>;
  skipped: string[];
  held: boolean;
  tokens: number;
  heldBlockId: string | null;
}

const result = async (db: Firestore, date: string): Promise<DayStateResult> => {
  const snap = await db.collection(COLLECTIONS.dayState).doc(date).get();
  return { ok: true, ...normalizeDayState(snap.data() as DayStateDoc | undefined) };
};

function assertSoftBlock(
  src: ScheduleV2Source,
  cur: Omit<DayStateResult, 'ok'>,
  date: string,
  dt: Date,
  blockId: string,
): string {
  // Restore the target for validation, regardless of its previous outcome.
  const phasesWith = (id: string) => compileDay(src.baseline, src.fixtures, src.occurrences, src.oneoffs, {
    date, done: cur.done.filter(d => d !== id), skipped: cur.skipped.filter(d => d !== id),
    choices: cur.choices, held: cur.held, tokens: cur.tokens,
  }, dt).phases;
  let target = phasesWith(blockId).find(p => p.id === blockId);
  if (!target) {
    // An older caller may still name a one-off's inserted block by its raw ID: resolve it when exactly
    // one of the day's one-offs inserts it, else say which IDs to use.
    const scoped = src.oneoffs.filter(o => o.date === date)
      .flatMap(o => o.ops.flatMap(op => op.op === 'insert' && op.block.id === blockId ? [insertedBlockId(o.id, blockId)] : []));
    if (scoped.length > 1) {
      throw new ServiceError('invalid-argument', `"${blockId}" is ambiguous on ${date}; use one of ${scoped.map(id => `"${id}"`).join(', ')}.`);
    }
    if (scoped.length === 1) target = phasesWith(scoped[0]).find(p => p.id === scoped[0]);
  }
  if (!target) throw new ServiceError('not-found', `"${blockId}" is not scheduled on ${date}.`);
  if (target.hard) throw new ServiceError('failed-precondition', `"${blockId}" is a scheduled event and cannot be marked done or skipped.`);
  return target.id;
}

async function markOutcome(
  db: Firestore, date: string, blockId: string, field: 'done' | 'skipped', selected: boolean,
): Promise<DayStateResult> {
  if (!blockId) throw new ServiceError('invalid-argument', 'blockId is required.');
  if (typeof selected !== 'boolean') throw new ServiceError('invalid-argument', 'The outcome must be true or false.');
  const dt = parseDate(date);
  const ref = db.collection(COLLECTIONS.dayState).doc(date);
  return db.runTransaction(async tx => {
    const { source } = await readScheduleSource(tx, db);
    if (!source.baseline) throw new ServiceError('failed-precondition', 'Schedule v2 is not configured (scheduleV2/current).');
    const cur = normalizeDayState((await tx.get(ref)).data() as DayStateDoc | undefined);
    blockId = assertSoftBlock({ ...source, baseline: source.baseline }, cur, date, dt, blockId);
    const opposite = field === 'done' ? 'skipped' : 'done';
    if (selected) {
      if (!cur[field].includes(blockId)) cur[field].push(blockId);
      cur[opposite] = cur[opposite].filter(id => id !== blockId);
    } else {
      cur[field] = cur[field].filter(id => id !== blockId);
    }
    tx.set(ref, { date, done: cur.done, skipped: cur.skipped, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { ok: true, ...cur };
  });
}

/** Mark a soft block done; undo removes only the done outcome. */
export function markDoneCore(db: Firestore, input: MarkDoneInput): Promise<DayStateResult> {
  return markOutcome(db, input.date, input.blockId?.trim(), 'done', input.done);
}

/** Mark a soft block skipped; undo removes only the skipped outcome. */
export function skipBlockCore(db: Firestore, input: SkipBlockInput): Promise<DayStateResult> {
  return markOutcome(db, input.date, input.blockId?.trim(), 'skipped', input.skip);
}

export async function setDayStateAdminOutcome(
  db: Firestore,
  input: { date: string; done?: string[]; choices?: Record<string, 'before' | 'after'> },
): Promise<{ date: string }> {
  const date = input.date;
  const dt = parseDate(date);
  if (input.done !== undefined && (!Array.isArray(input.done) || input.done.some(id => typeof id !== 'string' || !id.trim()))) {
    throw new ServiceError('invalid-argument', 'done must be an array of block ids.');
  }
  if (input.done === undefined && input.choices === undefined) throw new ServiceError('invalid-argument', 'Send done and/or choices.');
  const ref = db.collection(COLLECTIONS.dayState).doc(date);
  return db.runTransaction(async tx => {
    const done = input.done === undefined ? undefined : [...new Set(input.done.map(id => id.trim()))];
    const src = done?.length ? (await readScheduleSource(tx, db)).source : undefined;
    const cur = normalizeDayState((await tx.get(ref)).data() as DayStateDoc | undefined);
    if (done?.length && !src?.baseline) {
      throw new ServiceError('failed-precondition', 'Schedule v2 is not configured (scheduleV2/current).');
    }
    if (done && src?.baseline) {
      for (const [i, blockId] of done.entries()) done[i] = assertSoftBlock({ ...src, baseline: src.baseline }, cur, date, dt, blockId);
    }
    const selected = new Set(done ?? cur.done);
    tx.set(ref, {
      date, done: [...selected], skipped: cur.skipped.filter(id => !selected.has(id)),
      ...(input.choices === undefined ? {} : { choices: input.choices }),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { date };
  });
}

/**
 * Toggle the global "bathroom button" pause for today. While held, the kiosk stops firing
 * alarms and advancing urgency; placement is unaffected (compile ignores `held`). Day-wide,
 * no block validation — just a flag the kiosk reads back.
 */
export async function setHoldCore(db: Firestore, input: SetHoldInput): Promise<DayStateResult> {
  const date = input.date;
  parseDate(date); // validate shape
  const ref = db.collection(COLLECTIONS.dayState).doc(date);
  // Remember the task active at pause so the paused screen can resolve it in one tap on
  // return; cleared on resume (or when paused from free time with no active task).
  const bid = input.blockId?.trim();
  const heldBlockId = input.held && bid ? bid : FieldValue.delete();
  await ref.set(
    { date, held: input.held === true, heldBlockId, updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
  return result(db, date);
}

/**
 * Award (or deduct, when negative) reward-economy tokens for today — the "bedtime bank"
 * pipe. Increments `dayState.tokens`; the compile extends lights-out per Baseline.tokenPolicy
 * (inert until a policy is set). The earning TRIGGERS (goals on time, correct lessons) are
 * wired later; this is the write path they'll call.
 */
export async function awardTokensCore(db: Firestore, input: AwardTokensInput): Promise<DayStateResult> {
  const date = input.date;
  parseDate(date); // validate shape
  if (typeof input.amount !== 'number' || !Number.isFinite(input.amount)) {
    throw new ServiceError('invalid-argument', 'amount must be a finite number.');
  }
  const ref = db.collection(COLLECTIONS.dayState).doc(date);
  await ref.set(
    { date, tokens: FieldValue.increment(input.amount), updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
  return result(db, date);
}

/**
 * Flip an ambiguous ordering for today (dinner before/after practice), or clear it back
 * to the fixture's default (value: null). Validates the key names a genuinely ambiguous
 * relationship on that date's fixtures.
 */
export async function setChoiceCore(db: Firestore, input: SetChoiceInput): Promise<DayStateResult> {
  const date = input.date;
  const key = input.key?.trim();
  if (!key) throw new ServiceError('invalid-argument', 'key is required.');
  if (input.value !== null && input.value !== 'before' && input.value !== 'after') {
    throw new ServiceError('invalid-argument', "value must be 'before', 'after', or null.");
  }
  parseDate(date); // validate shape

  const src = await loadSchedule(db);
  const known = src.fixtures.some((fx) => {
    const amb = fx.order?.ambiguous;
    return amb != null && `${fx.id}~${amb.with}` === key;
  });
  if (!known) throw new ServiceError('not-found', `"${key}" is not a flippable ordering.`);

  const ref = db.collection(COLLECTIONS.dayState).doc(date);
  await ref.set(
    { date, choices: { [key]: input.value === null ? FieldValue.delete() : input.value }, updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
  return result(db, date);
}
