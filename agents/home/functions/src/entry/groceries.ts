import { logger } from 'firebase-functions/v2';
import { scheduledJob } from '../platform/jobs';
import { HOME_ZONE } from '../platform/home';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { COL } from '../firestore/collections';
import { getDb, REGION, SECRETS } from '../platform/runtime';
import { askNightly } from '../groceries/day';
import { refreshFeed } from '../groceries/feed';
import { runLook } from '../groceries/looks';
import { planShopOnce } from '../groceries/run';
import { NO_STORE } from '../prices/kind';
import { STORE } from '../prices/stores';

/** After the prices (05:00) and the copy of the purchases (05:50). It settles the day of the next shop; the script answers that
 *  with findings, and Rupert answers those with a plan when something in them, the list or the sales has changed. */
export const groceryNight = scheduledJob(
  'groceryNight',
  { schedule: '15 6 * * *', timeZone: HOME_ZONE, region: REGION, timeoutSeconds: 120 },
  async () => { logger.info('grocery night', { ...(await askNightly(getDb(), Date.now())) }); },
);

/** Findings saved is a plan asked for. A failure is kept on the plan, where whoever asked will see it. */
export const groceryPlan = onDocumentWritten(
  { document: `${COL.groceryFindings}/{day}`, region: REGION, timeoutSeconds: 180, memory: '512MiB', secrets: [SECRETS.lens] },
  async (event) => {
    const data = event.data?.after.data();
    if (!data) return;
    const outcome = await planShopOnce(getDb(), data, Date.now());
    logger.info('grocery plan', { day: event.params.day, ...outcome });
  },
);

/** A store search written down is one to run. What was typed isn't logged. */
export const groceryLook = onDocumentCreated(
  { document: `${COL.storeLooks}/{id}`, region: REGION, timeoutSeconds: 120, memory: '1GiB', maxInstances: 1 },
  async (event) => {
    const text = event.data?.get('text') as string | undefined;
    if (!text) return;
    const r = await runLook(getDb(), event.params.id, text, STORE?.open() ?? NO_STORE, Date.now);
    await refreshFeed(getDb(), Date.now());
    logger[r.failed ? 'warn' : 'info']('store search', r);
  },
);
