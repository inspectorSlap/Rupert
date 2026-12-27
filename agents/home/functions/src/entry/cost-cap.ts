import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { enforceCap } from '../platform/cost-cap';
import { REGION } from '../platform/runtime';

/**
 * The budget notifies several times a day, so a failure here is tried again at the next notice. It runs as its own service
 * account, the only one that may unlink this project from billing: no other function, the public one included, can.
 */
export const costCap = onMessagePublished({ topic: 'cost-cap', region: REGION, timeoutSeconds: 60, serviceAccount: 'cost-cap@' }, async (event) => {
  await enforceCap(event.data.message.json);
});
