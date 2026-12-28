import tzOf from '@photostructure/tz-lookup';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { settings } from '../profile/settings';
import { follow, isZone, type Stay } from './local-time';

/** The time zones the operator has been in, kept beside the location they come from. `home` is there for the dashboard. */
export interface Clock { home: string; stays: Stay[]; maybe?: Stay | null }

const HOME = settings.static.timezone;
const FRESH_MS = 60_000;
/** The longest a function waits to hear where the operator is. */
const WAIT_MS = 2_000;
const KEPT = 60;
const doc = () => db.collection(COL.devices).doc('primary');

const read = (data: unknown): Clock => {
  const kept = (data as { clock?: Partial<Clock> } | undefined)?.clock;
  return { home: HOME, stays: Array.isArray(kept?.stays) ? kept.stays : [], maybe: kept?.maybe ?? null };
};

/**
 * The clock after a location fix, or null when nothing changes. A new zone counts from its first fix, once a second one agrees,
 * so one wrong fix never moves the day.
 */
export function clockAfter(clock: Clock, lat: number, lng: number, atMs: number): Clock | null {
  let zone: string;
  try { zone = tzOf(lat, lng); } catch { return null; }
  if (!isZone(zone)) return null;
  const now = clock.stays[clock.stays.length - 1]?.zone ?? clock.home;
  if (zone === now) return clock.maybe ? { ...clock, maybe: null } : null;
  if (clock.maybe?.zone !== zone) return { ...clock, maybe: { from: atMs, zone } };
  return { ...clock, stays: [...clock.stays, clock.maybe].slice(-KEPT), maybe: null };
}

/** Called for every location fix, by the one place that takes them in. */
export async function noteZone(lat: number, lng: number, atMs: number): Promise<void> {
  try {
    const next = await db.runTransaction(async (tx) => {
      const data = (await tx.get(doc())).data();
      const after = clockAfter(read(data), lat, lng, atMs) ?? (data?.clock ? null : read(data));
      if (after) tx.set(doc(), { clock: after }, { mergeFields: ['clock'] });
      return after;
    });
    if (!next) return;
    follow(HOME, next.stays);
    logger.info('whereabouts: time zone', { zone: next.stays[next.stays.length - 1]?.zone ?? HOME, maybe: next.maybe?.zone ?? null });
  } catch (err) {
    logger.warn('whereabouts: the time zone was not kept', { err: (err as Error)?.message });
  }
}

let readAt = 0;
let reading: Promise<void> | null = null;
/** Before any function runs: every date said or counted goes by where the operator is. It must never stop the function. */
export function findOperator(): Promise<void> {
  if (Date.now() - readAt < FRESH_MS) return Promise.resolve();
  reading ??= (async () => {
    try {
      follow(HOME, read((await doc().get()).data()).stays);
      readAt = Date.now();
    } catch (err) {
      logger.warn('whereabouts: not read, so the last known time zone stays', { err: (err as Error)?.message });
    } finally { reading = null; }
  })();
  let timer: NodeJS.Timeout;
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, WAIT_MS); });
  return Promise.race([reading, late]).finally(() => clearTimeout(timer));
}

/** What PM is told: zones and when, never a place. */
export async function zonesForPm(): Promise<Stay[]> {
  return read((await doc().get()).data()).stays;
}
