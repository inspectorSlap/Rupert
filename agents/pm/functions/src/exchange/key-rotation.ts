import * as logger from 'firebase-functions/logger';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { KEY_SECRET, rotateExchangeKey } from './key';
import { hasExchange } from './url';

export const exchangeKeyRotation = hasExchange ? onMessagePublished(
  { topic: 'swarm-key-rotation', region: 'us-central1', timeoutSeconds: 120, secrets: ['SWARM_API_KEY', 'SWARM_WEBHOOK_SECRET'] },
  async (event) => {
    const { eventType, secretId } = event.data.message.attributes ?? {};
    if (eventType !== 'SECRET_ROTATE' || !secretId?.endsWith(`/secrets/${KEY_SECRET}`)) return;
    try {
      await rotateExchangeKey();
    } catch (err: any) {
      logger.error('exchangeKeyRotation failed; PM keeps its current key', { err: err?.message });
    }
  },
) : undefined;
