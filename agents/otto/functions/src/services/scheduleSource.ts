import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { ServiceError } from '../lib/errors';
import { COLLECTIONS, SINGLETON_IDS } from '../lib/types';
import { SCHEDULE_TIERS, cascadeFixtureRemoval, validateScheduleSource, type SchedulePatch, type ScheduleSource } from '../lib/scheduleV2/validation';
import { settings } from '../profile/settings';

const DEFAULT_TZ = settings.timezone;
export const scheduleSourceRef = (db: Firestore) => db.collection(COLLECTIONS.scheduleV2).doc('current');

export interface ScheduleSnapshot {
  exists: boolean;
  source: ScheduleSource;
  revision: number;
  updatedAt: string | null;
}

function snapshotOf(snapshot: FirebaseFirestore.DocumentSnapshot): ScheduleSnapshot {
  const data = snapshot.data() ?? {};
  const revision = data.revision === undefined ? 0 : data.revision;
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new ServiceError('failed-precondition', 'Stored schedule revision is invalid.');
  }
  const stored = Object.fromEntries(SCHEDULE_TIERS.map(tier => [tier, data[tier]]).filter(([, value]) => value !== undefined));
  return {
    exists: snapshot.exists, revision,
    source: { tz: DEFAULT_TZ, baseline: null, fixtures: [], occurrences: [], oneoffs: [], ...stored },
    updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt.toDate().toISOString() : null,
  };
}

export async function getScheduleSnapshot(db: Firestore): Promise<ScheduleSnapshot> {
  return snapshotOf(await scheduleSourceRef(db).get());
}

export async function readScheduleSource(tx: Transaction, db: Firestore): Promise<ScheduleSnapshot> {
  return snapshotOf(await tx.get(scheduleSourceRef(db)));
}

/** Commit complete top-level tiers under the transaction that read their predecessor. */
export function writeScheduleSource(tx: Transaction, db: Firestore, current: ScheduleSnapshot, patch: SchedulePatch): number {
  const sent = SCHEDULE_TIERS.filter(tier => patch[tier] !== undefined);
  if (sent.length === 0) return current.revision;
  // A removed fixture takes its occurrences and the one-off effects aimed at it along.
  const cascade = cascadeFixtureRemoval(current.source,
    { ...current.source, ...Object.fromEntries(sent.map(tier => [tier, patch[tier]])) } as ScheduleSource);
  const changed = [...new Set([...sent, ...cascade.changed])];
  const merged = validateScheduleSource(cascade.source);
  const revision = current.revision + 1;
  if (!Number.isSafeInteger(revision)) throw new ServiceError('failed-precondition', 'Schedule revision exhausted.');
  const stamp = { revision, updatedAt: FieldValue.serverTimestamp() };
  // update() replaces each named map/array as a unit, unlike a recursive merge set.
  if (current.exists) tx.update(scheduleSourceRef(db), { ...Object.fromEntries(changed.map(tier => [tier, merged[tier]])), ...stamp });
  else tx.set(scheduleSourceRef(db), { ...merged, ...stamp });
  if (changed.includes('baseline')) {
    const frame = merged.baseline?.frames.school;
    // The school anchor by its tag, not whichever block anchor comes first.
    const school = frame?.anchors.find(anchor => anchor.role === 'block' && anchor.tag === 'school' && anchor.end !== undefined);
    if (frame && school?.end) {
      // Kiosk reads these fields directly from appConfig/kiosk. Leave nightStart and other settings alone.
      const kiosk = db.collection(COLLECTIONS.appConfig).doc(SINGLETON_IDS.appConfig);
      tx.set(kiosk, { wake: frame.wake, bedtime: frame.sleep, schoolStart: school.at, schoolEnd: school.end }, { merge: true });
    }
  }
  return revision;
}
