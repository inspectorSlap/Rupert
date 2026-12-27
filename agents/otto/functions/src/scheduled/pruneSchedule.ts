import { scheduledJob } from '../lib/jobs';
import { logger } from 'firebase-functions/v2';
import { REGION, getDb } from '../lib/runtime';
import { settings } from '../profile/settings';
import { pruneStaleScheduleCore } from '../services/pruneSchedule';

/**
 * Daily (3am): drop past-dated one-offs/occurrences from scheduleV2/current so stale or
 * misdated automated items can't accumulate — Life's calendar sync merge-writes without
 * pruning. Pure hygiene; the compiler already ignores non-today one-offs (see services/pruneSchedule).
 */
export const pruneSchedule = scheduledJob(
  'pruneSchedule',
  { schedule: '0 3 * * *', timeZone: settings.timezone, region: REGION },
  async () => {
    const r = await pruneStaleScheduleCore(getDb(), new Date());
    if (r.changed) logger.info('pruneSchedule', r);
  },
);
