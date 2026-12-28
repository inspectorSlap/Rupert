import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { homeZone } from '../profile/settings';
import { follow, isZone, type Stay } from './local-time';

// PM is told which time zones the operator has been in, and since when. Life works that out from their phone and answers PM's
// status report with it. It never says where they are.
const FRESH_MS = 60_000;
/** The longest a function waits to hear where the operator is. */
const WAIT_MS = 2_000;
const KEPT = 60;
const doc = () => db.collection('settings').doc('clock');

const staysOf = (given: unknown): Stay[] | null => {
  const stays = (given as { stays?: unknown } | null | undefined)?.stays;
  if (!Array.isArray(stays)) return null;
  return stays.filter((s) => Number.isFinite(s?.from) && isZone(s?.zone)).slice(-KEPT).map(({ from, zone }) => ({ from, zone }));
};

let known = '';
/** Life's answer to a status report. An answer without zones changes nothing. */
export async function learnZones(reply: unknown): Promise<void> {
  const stays = staysOf(reply);
  if (!stays || JSON.stringify(stays) === known) return;
  await doc().set({ home: homeZone, stays });
  follow(homeZone, stays);
  known = JSON.stringify(stays);
  logger.info('whereabouts: time zone', { zone: stays[stays.length - 1]?.zone ?? homeZone });
}

let readAt = 0;
let reading: Promise<void> | null = null;
/** Before any function runs: every date said or counted goes by where the operator is. It must never stop the function. */
export function findOperator(): Promise<void> {
  if (Date.now() - readAt < FRESH_MS) return Promise.resolve();
  reading ??= (async () => {
    try {
      const stays = staysOf((await doc().get()).data()) ?? [];
      follow(homeZone, stays);
      known = JSON.stringify(stays);
      readAt = Date.now();
    } catch (err) {
      logger.warn('whereabouts: not read, so the last known time zone stays', { err: (err as Error)?.message });
    } finally { reading = null; }
  })();
  let timer: NodeJS.Timeout;
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, WAIT_MS); });
  return Promise.race([reading, late]).finally(() => clearTimeout(timer));
}
