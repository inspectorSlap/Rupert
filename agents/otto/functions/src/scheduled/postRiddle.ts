import { scheduledJob } from '../lib/jobs';
import { logger } from 'firebase-functions/v2';
import { REGION, getDb } from '../lib/runtime';
import { RIDDLE_TZ, postNextRiddleCore } from '../services/riddles';

/**
 * Daily (6am): put up the next riddle if the last one is closed (services/riddles.ts). An
 * open riddle stays; there is no "one a day" — the cadence is "the morning after one is finished".
 */
export const postRiddle = scheduledJob('postRiddle', { schedule: '0 6 * * *', timeZone: RIDDLE_TZ, region: REGION }, async () => {
  const r = await postNextRiddleCore(getDb(), new Date());
  logger.info('postRiddle', r);
});
