import { isDeepStrictEqual } from 'node:util';
import {
  getOttoSchedule, OttoScheduleConflict, previewOttoDay, revisionOf, setOttoSchedule, updateOttoSchedule,
  type OttoSchedulePatch, type OttoScheduleV2,
} from './admin-client';
import { planEdit, type Edit, type EditRequest } from './edits';
import { verifyOutcome, type OttoVerification } from './verify';
import type { OneOff, Phase } from './schedule-ops-v2';

type CompiledDay = Awaited<ReturnType<typeof previewOttoDay>>;

/** The schedule and the compiled days as they are after a save, each read at most once. */
class After {
  private stored?: Promise<OttoScheduleV2>;
  private days: Record<string, Promise<CompiledDay>> = {};
  schedule() { return this.stored ??= getOttoSchedule(); }
  day(date: string) { return this.days[date] ??= previewOttoDay(date); }
}

async function prove(edit: Edit, after: After): Promise<OttoVerification> {
  const { proof } = edit;
  try {
    if (typeof proof === 'function') return proof(await after.schedule());
    const { phases } = await after.day(proof.date);
    return verifyOutcome((Array.isArray(phases) ? phases : []) as Phase[], proof);
  } catch (e: any) {
    return typeof proof === 'function'
      ? { verified: false, reason: `could not read Otto's schedule back to confirm (${e?.message ?? 'read failed'})`, observed: '(schedule unavailable)' }
      : { verified: false, reason: `could not read Otto's compiled ${proof.date} to confirm (${e?.message ?? 'preview failed'})`, observed: '(preview unavailable)' };
  }
}

/** This edit over a schedule that may have moved since it was read. Null: nothing to write. */
export function rebase(edit: Edit, read: OttoScheduleV2, latest: OttoScheduleV2): OttoSchedulePatch | null {
  const now = edit.own(latest);
  if (isDeepStrictEqual(now, edit.want)) return null;
  if (latest !== read && !isDeepStrictEqual(now, edit.own(read))) {
    throw new OttoScheduleConflict(`${edit.name} was changed by another edit meanwhile, so it was left as it is.`);
  }
  return edit.patch(latest);
}

export type Outcome =
  | { state: 'stale'; reason: string }
  | { state: 'saved'; proof: OttoVerification; oneoffs: OneOff[]; kioskWindows?: string; after: After };

/**
 * The one way Life changes Otto's schedule: save over the schedule that was read, then prove it took.
 * When someone else changed the schedule meanwhile, nothing of theirs is written over:
 *  - 'ask': the operator's own edit. Nothing is saved and he is told, since he decided on a schedule that has moved.
 *  - 'retry': a background job's own entry, put again over the new schedule unless that entry itself was changed.
 */
export async function saveEdit(edit: Edit, read: OttoScheduleV2, whenMoved: 'ask' | 'retry'): Promise<Outcome> {
  let patch: OttoSchedulePatch | null, kioskWindows: string | undefined;
  try {
    if (whenMoved === 'retry') ({ patch } = await updateOttoSchedule(read, latest => rebase(edit, read, latest)));
    else {
      patch = edit.patch(read);
      ({ kioskWindows } = await setOttoSchedule({ ...patch, expectedRevision: revisionOf(read) }));
    }
  } catch (e) {
    if (!(e instanceof OttoScheduleConflict)) throw e;
    return { state: 'stale', reason: e.message };
  }
  const after = new After();
  return { state: 'saved', proof: await prove(edit, after), oneoffs: (patch?.oneoffs ?? read.oneoffs ?? []) as OneOff[], kioskWindows, after };
}

export interface AppChange { edit: EditRequest; expectedRevision?: number | null; days?: string[] }

/** A change from the web app's Otto page, answered with the schedule and the days it shows, as they are afterwards. */
export async function changeFromApp({ edit, expectedRevision, days }: AppChange) {
  const read = await getOttoSchedule();
  if (expectedRevision != null && expectedRevision !== revisionOf(read)) throw new OttoScheduleConflict();
  // the browser sends a field left out as null
  const request = Object.fromEntries(Object.entries(edit ?? {}).filter(([, v]) => v != null)) as EditRequest;
  const done = await saveEdit(planEdit(request, read), read, 'ask');
  if (done.state === 'stale') throw new OttoScheduleConflict(done.reason);
  const [schedule, shown] = await Promise.all([
    done.after.schedule().catch(() => null),
    Promise.all([...new Set(days ?? [])].map(d => done.after.day(d).then(day => [d, day] as const, () => null))),
  ]);
  return {
    verified: done.proof.verified, reason: done.proof.reason, kioskWindows: done.kioskWindows ?? null,
    schedule, days: Object.fromEntries(shown.filter(d => d !== null)),
  };
}
