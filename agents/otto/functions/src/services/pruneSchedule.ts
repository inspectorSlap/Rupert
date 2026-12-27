// ─── pruneSchedule — belt-and-suspenders: drop past-dated one-offs/occurrences ───
//
// Admin schedule edits validate the merged source and can retain older entries.
// This sweep removes expired one-offs and occurrences using the schedule's timezone.
// Week-scoped reminders are kept through the end of their week.

import type { Firestore } from 'firebase-admin/firestore';
import { DateTime } from 'luxon';
import type { Occurrence, OneOff } from '../lib/scheduleV2/types';
import { readScheduleSource, writeScheduleSource } from './scheduleSource';

export interface PruneResult {
  today: string;
  oneoffs: { kept: number; dropped: number };
  occurrences: { kept: number; dropped: number };
  changed: boolean;
}

/**
 * The last date a one-off is still relevant. Normally its own date; a 'week'-scoped note
 * (spirit week) stays live through the whole week it falls in, so it survives the prune
 * until date+6 rather than being dropped on day two. `YYYY-MM-DD` strings compare lexically.
 */
function effectiveEnd(o: OneOff): string {
  if (o.kind === 'note' && o.scope === 'week' && typeof o.date === 'string') {
    return DateTime.fromISO(o.date).plus({ days: 6 }).toISODate() ?? o.date;
  }
  return o.date;
}

/** Pure: keep only entries still relevant today or later. `YYYY-MM-DD` strings compare lexically. */
export function prunePast(
  oneoffs: OneOff[],
  occurrences: Occurrence[],
  today: string,
): { oneoffs: OneOff[]; occurrences: Occurrence[]; result: PruneResult } {
  const keptOne = oneoffs.filter((o) => typeof o.date === 'string' && effectiveEnd(o) >= today);
  const keptOcc = occurrences.filter((o) => typeof o.date === 'string' && o.date >= today);
  const result: PruneResult = {
    today,
    oneoffs: { kept: keptOne.length, dropped: oneoffs.length - keptOne.length },
    occurrences: { kept: keptOcc.length, dropped: occurrences.length - keptOcc.length },
    changed: keptOne.length !== oneoffs.length || keptOcc.length !== occurrences.length,
  };
  return { oneoffs: keptOne, occurrences: keptOcc, result };
}

/** Read scheduleV2/current, drop past one-offs/occurrences (in the doc's tz), write back if changed. */
export async function pruneStaleScheduleCore(db: Firestore, now: Date): Promise<PruneResult> {
  const empty: PruneResult = { today: '', oneoffs: { kept: 0, dropped: 0 }, occurrences: { kept: 0, dropped: 0 }, changed: false };
  return db.runTransaction(async tx => {
    const current = await readScheduleSource(tx, db);
    if (!current.exists) return empty;
    const source = current.source;
    const today = DateTime.fromJSDate(now).setZone(source.tz).toISODate() ?? DateTime.fromJSDate(now).toISODate();
    if (!today) return empty;
    const { oneoffs, occurrences, result } = prunePast(source.oneoffs, source.occurrences, today);
    if (result.changed) writeScheduleSource(tx, db, current, {
      ...(result.oneoffs.dropped ? { oneoffs } : {}),
      ...(result.occurrences.dropped ? { occurrences } : {}),
    });
    return result;
  });
}
