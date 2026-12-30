import { onRequest } from 'firebase-functions/v2/https';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { scheduledJob } from '../platform/jobs';
import { logger } from 'firebase-functions/v2';
import { KEY_SECRET, rotateExchangeKey } from '../exchange/key';
import { emitStatus, PERIOD_MIN } from '../exchange/status';
import { handleSwarmSignal } from '../exchange/swarmSignal';
import { hasExchange } from '../exchange/url';
import { askGroceries } from '../groceries/answer';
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

/** What the Exchange delivers. Public by address, closed by the webhook secret. */
export const swarmSignal = hasExchange ? onRequest(
  { region: REGION, cors: false, invoker: 'public', maxInstances: 2, timeoutSeconds: 60, memory: '512MiB', secrets: [SECRETS.swarmWebhook] },
  async (req, res) => {
    try {
      const r = await handleSwarmSignal({ method: req.method, secret: req.get('x-webhook-secret'), body: req.body }, { answer: (ask) => askGroceries(getDb(), ask, Date.now()) });
      res.status(r.status).json(r.body);
    } catch (err) {
      logger.error('swarmSignal: request failed', { err: (err as Error)?.message });
      res.status(500).json({ ok: false, error: 'internal' });
    }
  },
) : undefined;
