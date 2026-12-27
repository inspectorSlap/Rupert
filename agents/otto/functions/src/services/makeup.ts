// ─── makeup — move a skipped once-weekly class to its makeup day ───────────────────────
//
// "Skipped this class" relocates the fixture to its makeup day THIS week. The compiler already
// moves a fixture when an occurrence lands on a non-recur day (it drops the recur-day instance
// that week), so this just writes that occurrence on the
// fixture's makeup day. Called by the `scheduleMakeup` callable (kid/caregiver), so no direct writes
// from the Pi.

import type { Firestore } from 'firebase-admin/firestore';
import { DateTime } from 'luxon';
import { ServiceError } from '../lib/errors';
import { readScheduleSource, writeScheduleSource } from './scheduleSource';

/** The Sunday (ISO date) that starts the week containing `date` — matches the compiler's week. */
function weekStart(date: string): string {
  const d = DateTime.fromISO(date);
  const iso = d.minus({ days: d.weekday % 7 }).toISODate(); // luxon weekday 1=Mon..7=Sun → %7: Sun=0
  if (!iso) throw new ServiceError('invalid-argument', `bad date "${date}"`);
  return iso;
}

/** The date of weekday `targetDay` (0=Sun..6=Sat) in the same week as `date`. */
export function makeupDate(date: string, targetDay: number): string {
  const iso = DateTime.fromISO(weekStart(date)).plus({ days: targetDay }).toISODate();
  if (!iso) throw new ServiceError('invalid-argument', `bad date "${date}"`);
  return iso;
}

export interface MakeupResult {
  fixtureId: string;
  makeupDate: string;
  at: string;
}

/**
 * Relocate `fixtureId`'s class this week to its makeup day. Validates the fixture exists and has
 * a `makeup` config; writes (replacing any same-week occurrence for it) the makeup occurrence.
 */
export async function scheduleMakeupCore(
  db: Firestore,
  input: { fixtureId: string; date: string },
): Promise<MakeupResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ServiceError('invalid-argument', 'date must be YYYY-MM-DD.');
  const inputWeek = weekStart(input.date);
  return db.runTransaction(async tx => {
    const current = await readScheduleSource(tx, db);
    if (!current.exists) throw new ServiceError('failed-precondition', 'scheduleV2/current not seeded.');
    const fx = current.source.fixtures.find(f => f.id === input.fixtureId);
    if (!fx) throw new ServiceError('not-found', `no fixture "${input.fixtureId}".`);
    if (!fx.makeup) throw new ServiceError('failed-precondition', `${fx.label} has no makeup day.`);

    const date = makeupDate(input.date, fx.makeup.day);
    const matches = (o: { fixtureId: string; date: string }) => o.fixtureId === fx.id && weekStart(o.date) === inputWeek;
    const existing = current.source.occurrences.filter(matches);
    const result = { fixtureId: fx.id, makeupDate: date, at: fx.makeup.at };
    if (existing.length === 1 && existing[0].date === date && existing[0].at === fx.makeup.at && existing[0].skip !== true) {
      return result;
    }
    writeScheduleSource(tx, db, current, {
      occurrences: [...current.source.occurrences.filter(o => !matches(o)), { fixtureId: fx.id, date, at: fx.makeup.at }],
    });
    return result;
  });
}
