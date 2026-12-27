import { logger } from 'firebase-functions/v2';
import { scheduledJob } from '../platform/jobs';
import { HOME_ZONE } from '../platform/home';
import { getDb, REGION } from '../platform/runtime';
import { refreshFeed } from '../groceries/feed';
import { checkPrices } from '../prices/run';
import { STORE } from '../prices/stores';

/** A run that stops early still keeps what it learned; the next starts with what this one didn't reach. */
export const storePrices = scheduledJob(
  'storePrices',
  { schedule: '0 5 * * *', timeZone: HOME_ZONE, region: REGION, timeoutSeconds: 1800, memory: '1GiB', retryCount: 0 },
  async () => {
    if (STORE) {
      const r = await checkPrices(getDb(), Date.now);
      if (!r) { logger.info('store prices: already running'); return; }
      logger[r.prices.stopped || r.shelf?.stopped ? 'warn' : 'info']('store prices', { ...r });
    } else logger.info('store prices: off, as HOME_STORE names no store');
    // Also what turns a price old, a sale over or a shop past, when nothing else changes.
    await refreshFeed(getDb(), Date.now());
  },
);
