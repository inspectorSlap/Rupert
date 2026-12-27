/**
 * Admin cores for Schedule v2 + runtime signals + nudges — the server surface Life
 * drives to manage Otto. Pure (db, input) so they're emulator-testable; the
 * boundary (exchange/swarmSignal.ts, admin/adminV2Api.ts) handles auth + transport.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, type DayStateDoc } from '../lib/types';
import { ServiceError } from '../lib/errors';
import { isParent } from '../lib/parents';
import { settings } from '../profile/settings';
import { normalizeDayState, setDayStateAdminOutcome } from './dayState';
import { compileDay } from '../lib/scheduleV2/compile';
import { parseSchedulePatch, scheduleDate, SCHEDULE_TIERS, type ScheduleSource } from '../lib/scheduleV2/validation';
import { getScheduleSnapshot, readScheduleSource, writeScheduleSource } from './scheduleSource';

export interface ScheduleDoc extends ScheduleSource {
  revision: number;
  updatedAt: string | null;
  /** Not part of the schedule: who a message on the tile can be from, for Life's Otto page. */
  parents: { id: string; name: string }[];
}

export async function getScheduleCore(db: Firestore): Promise<ScheduleDoc> {
  const { source, revision, updatedAt } = await getScheduleSnapshot(db);
  return { ...source, revision, updatedAt, parents: settings.parents.map(({ id, name }) => ({ id, name })) };
}

/** Replace selected top-level tiers only if they were prepared from the current revision. */
export async function setScheduleCore(db: Firestore, input: unknown): Promise<{ wrote: string[]; revision: number }> {
  const { expectedRevision, ...patch } = parseSchedulePatch(input);
  const wrote = SCHEDULE_TIERS.filter(tier => patch[tier] !== undefined);
  return db.runTransaction(async tx => {
    const current = await readScheduleSource(tx, db);
    if (expectedRevision !== current.revision) {
      throw new ServiceError('aborted', 'Schedule changed. Reload it and recompute the update.');
    }
    return { wrote, revision: writeScheduleSource(tx, db, current, patch) };
  });
}

const parseDate = (date: string): Date => {
  if (!scheduleDate.safeParse(date).success) throw new ServiceError('invalid-argument', 'Expected a real calendar date in YYYY-MM-DD format.');
  const [year, month, day] = date.split('-').map(Number);
  const local = new Date(0);
  local.setFullYear(year, month - 1, day);
  local.setHours(0, 0, 0, 0);
  return local;
};

/** Compile a date exactly as the kiosk would (baseline + fixtures + one-offs + dayState),
 *  so the editor can preview the result of an edit before/after saving. */
export async function previewDayCore(db: Firestore, date: string) {
  const localDate = parseDate(date);
  const s = await getScheduleCore(db);
  if (!s.baseline) throw new ServiceError('failed-precondition', 'Schedule v2 is not configured.');
  const ds = (await db.collection(COLLECTIONS.dayState).doc(date).get()).data() as DayStateDoc | undefined;
  const { done, skipped, choices, tokens, held } = normalizeDayState(ds);
  const state = { date, done, skipped, choices, tokens, held };
  const it = compileDay(s.baseline, s.fixtures, s.occurrences, s.oneoffs, state, localDate);
  return { ...state, revision: s.revision, phases: it.phases, flags: it.flags };
}

export interface SendNudgeInput {
  context: string;
  from: string;
  text: string;
  cta?: string;
  date?: string;
}

/** Add a tile nudge (a parent's or Otto's word for the child). */
export async function sendNudgeCore(db: Firestore, input: SendNudgeInput): Promise<{ id: string }> {
  const text = input.text?.trim();
  if (!text) throw new ServiceError('invalid-argument', 'A message is required.');
  if (text.length > 240) throw new ServiceError('invalid-argument', 'Message too long (max 240).');
  if (input.context !== 'school' && input.context !== 'free') throw new ServiceError('invalid-argument', "context must be 'school' or 'free'.");
  if (input.from !== 'otto' && !isParent(input.from)) {
    throw new ServiceError('invalid-argument', `from must be ${settings.parents.map(p => `'${p.id}'`).join(', ')}, or 'otto'.`);
  }
  if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ServiceError('invalid-argument', 'date must be YYYY-MM-DD.');
  const ref = await db.collection(COLLECTIONS.nudges).add({
    context: input.context,
    from: input.from,
    text,
    ...(input.cta ? { cta: String(input.cta).slice(0, 60) } : {}),
    ...(input.date ? { date: input.date } : {}),
    createdAt: FieldValue.serverTimestamp(),
    createdBy: 'admin',
  });
  return { id: ref.id };
}

export interface SetDayStateInput {
  date: string;
  done?: string[];
  choices?: Record<string, 'before' | 'after'>;
}

/** Parent/Rupert sets today's runtime signals directly (e.g. "he already showered", or a
 *  dinner↔practice flip). Merges into `dayState/{date}`. */
export async function setDayStateAdminCore(db: Firestore, input: SetDayStateInput): Promise<{ date: string }> {
  return setDayStateAdminOutcome(db, input);
}
