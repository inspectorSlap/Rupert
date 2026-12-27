/**
 * Otto rotates its own exchange key (key.ts). Secret Manager's rotation schedule on SWARM_API_KEY publishes SECRET_ROTATE
 * to the swarm-key-rotation topic; the schedule lives on the secret, not in code (the key tool
 * sets it: docs/credentials.md). A failure leaves Otto on its current key, and the exchange alerts when a key is overdue.
 */
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { logger } from 'firebase-functions/v2';
import { REGION, SECRETS } from '../lib/runtime';
import { KEY_SECRET, rotateExchangeKey } from './key';
import { hasExchange } from './url';

export const exchangeKeyRotation = hasExchange ? onMessagePublished(
  { topic: 'swarm-key-rotation', region: REGION, timeoutSeconds: 120, secrets: [SECRETS.swarmExchange, SECRETS.swarmWebhook] },
  async (event) => {
    const { eventType, secretId } = event.data.message.attributes ?? {};
    if (eventType !== 'SECRET_ROTATE' || !secretId?.endsWith(`/secrets/${KEY_SECRET}`)) return;   // the topic carries other events too
    try {
      await rotateExchangeKey();
    } catch (err) {
      logger.error('exchangeKeyRotation failed; Otto keeps its current key', err instanceof Error ? err.message : String(err));
    }
  },
) : undefined;
