import { z } from 'zod';
import { SchedulingRejected } from './scheduling-contract';
import * as logger from 'firebase-functions/logger';
import { acceptedWebhookSecrets } from '../exchange/key';
import { timingSafeEqualStr } from '../platform/timing-safe';
import { handleSchedulingRequest, handleBookingConfirm, handleTicketCreate } from './scheduler';
import { isLifeToPmType, runLifeToPmCommand, SeCommandRejected } from './se-commands';

export const PM_AGENT_ID = 'rupert-pm';
const LIFE_AGENT_ID = 'rupert-life';

export interface WebhookRequest {
  method:  string;
  headers: Record<string, string | string[] | undefined>;
  body:    unknown;
}
export interface WebhookResponse {
  status(code: number): WebhookResponse;
  json(body: unknown): unknown;
}

export async function handleSwarmWebhook(req: WebhookRequest, res: WebhookResponse): Promise<void> {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }

  const header = req.headers['x-webhook-secret'];
  const provided = typeof header === 'string' ? header.trim() : '';
  const accepted = provided ? await acceptedWebhookSecrets(provided) : [];
  if (!accepted.some((secret) => timingSafeEqualStr(provided, secret))) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }

  const envelope = z.object({
    commandId: z.string().min(1).max(256),
    type: z.string().min(1).max(100),
    payload: z.unknown(),
    fromAgentId: z.unknown().optional(),
  }).safeParse(req.body);
  if (!envelope.success) { res.status(400).json({ error: 'Invalid command envelope' }); return; }
  const { commandId, type, payload, fromAgentId } = envelope.data;
  const supported = isLifeToPmType(type) || ['SCHEDULING_REQUEST', 'BOOKING_CONFIRM', 'TICKET_CREATE'].includes(type);
  if (!supported) { res.status(400).json({ error: `Unknown type: ${type}` }); return; }
  if (fromAgentId !== LIFE_AGENT_ID) {
    logger.warn('swarmScheduling: sender not allowed for type', { commandId, type });
    res.status(403).json({ ok: false, error: `${type} is accepted only from ${LIFE_AGENT_ID}` }); return;
  }

  logger.info('swarmScheduling: received', { commandId, type, fromAgentId });

  if (isLifeToPmType(type)) {
    try {
      const { reply } = await runLifeToPmCommand(type, payload);
      res.status(200).json(reply === undefined ? { ok: true } : { ok: true, reply });
    } catch (err: any) {
      const status = err instanceof SeCommandRejected ? 400 : 500;
      logger.error('swarmScheduling: handler failed', { commandId, type, status, err: err?.message });
      res.status(status).json({ ok: false, error: err?.message ?? String(err) });
    }
    return;
  }

  try {
    if (type === 'SCHEDULING_REQUEST') {
      await handleSchedulingRequest(payload);
    } else if (type === 'BOOKING_CONFIRM') {
      const booking = await handleBookingConfirm(payload);
      res.status(200).json({
        ok: true,
        reply: {
          operationId: booking.operationId,
          booked: !!booking.event,
          followUpPending: booking.followUpPending,
          needsReview: booking.needsReview,
        },
      });
      return;
    } else if (type === 'TICKET_CREATE') {
      await handleTicketCreate(payload);
    } else {
      logger.warn('swarmScheduling: unknown type', { type });
      res.status(400).json({ error: `Unknown type: ${type}` }); return;
    }
    res.status(200).json({ ok: true });
  } catch (err: any) {
    logger.error('swarmScheduling: handler failed', { type, err: err?.message });
    res.status(err instanceof SchedulingRejected ? err.status : 500).json({ ok: false, error: err?.message });
  }
}
