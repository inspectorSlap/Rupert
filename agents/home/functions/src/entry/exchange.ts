import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { scheduledJob } from '../platform/jobs';
import { logger } from 'firebase-functions/v2';
import { KEY_SECRET, rotateExchangeKey } from '../exchange/key';
import { emitStatus, PERIOD_MIN } from '../exchange/status';
import { hasExchange } from '../exchange/url';
import { getDb, REGION, SECRETS } from '../platform/runtime';

/** A failed post is logged; Life's silence alarm is what notices a stopped reporter. */
export const homeStatusHeartbeat = hasExchange ? scheduledJob(
  'homeStatusHeartbeat',
  { schedule: `every ${PERIOD_MIN} minutes`, region: REGION, timeoutSeconds: 120, secrets: [SECRETS.exchangeKey, SECRETS.lens] },
  async () => {
    try { await emitStatus({ db: getDb() }); } catch (err) { logger.error('status: not sent', { err: (err as Error)?.message }); }
  },
) : undefined;

/** Secret Manager's rotation schedule on SWARM_API_KEY publishes here. The topic carries its other events too. */
export const exchangeKeyRotation = hasExchange ? onMessagePublished(
  { topic: 'swarm-key-rotation', region: REGION, timeoutSeconds: 120, secrets: [SECRETS.exchangeKey] },
  async (event) => {
    const { eventType, secretId } = event.data.message.attributes ?? {};
    if (eventType !== 'SECRET_ROTATE' || !secretId?.endsWith(`/secrets/${KEY_SECRET}`)) return;
    try { await rotateExchangeKey(); } catch (err) { logger.error('exchange key not rotated; the current key stands', { err: (err as Error)?.message }); }
  },
) : undefined;
