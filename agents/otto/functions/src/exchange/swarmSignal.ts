/**
 * swarmSignal — Otto's Swarm Exchange webhook.
 *
 * The exchange delivers `{ commandId, type, payload, fromAgentId }` with `x-webhook-secret` (Secret Manager
 * `SWARM_WEBHOOK_SECRET`, the twin of what Otto's exchange registration holds) and `x-rupert-run-mode`.
 *
 *   OTTO_ADMIN { op, body? }  (from rupert-life only) → runs that admin op (admin/ops.ts, the same code as the
 *                             HTTP admin API) and answers 200 { ok: true, reply: <the op's response body> }.
 *                             A client mistake in the op (a 4xx from its endpoint, e.g. a schedule that fails
 *                             validation) is still a reply: `{ ok: false, error }`, so Life can show Otto's
 *                             message. Only an internal failure (5xx) answers non-2xx, which makes the command
 *                             dead on the exchange (a dead letter and an alert).
 *   anything else             → 400.
 *
 * The exchange records the hop on the lens itself.
 */
import { timingSafeEqual } from 'node:crypto';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { REGION, SECRETS } from '../lib/runtime';
import { isAdminOp, runAdminOp } from '../admin/ops';
import { acceptedWebhookSecrets } from './key';
import { hasExchange } from './url';

/** The only agent that may run Otto's admin ops. */
export const OTTO_ADMIN_SENDER = 'rupert-life';

export interface SignalRequest {
  method: string;
  secret: string | undefined;     // x-webhook-secret
  runMode: string | undefined;    // x-rupert-run-mode
  body: unknown;
}
export interface SignalResponse {
  status: number;
  body: Record<string, unknown>;
}

/** Constant-time compare of the presented secret against the newest SWARM_WEBHOOK_SECRET and the one before it (key.ts). */
export async function webhookAuthorized(presented: string | undefined): Promise<boolean> {
  const got = presented?.trim();
  if (!got) return false;
  const a = Buffer.from(got);
  return (await acceptedWebhookSecrets(got)).some((secret) => {
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

const reject = (status: number, error: string): SignalResponse => ({ status, body: { ok: false, error } });

/** The webhook, transport-free. */
export async function handleSwarmSignal(req: SignalRequest): Promise<SignalResponse> {
  if (!(await webhookAuthorized(req.secret))) return reject(401, 'unauthorized');
  if (req.method !== 'POST') return reject(405, 'method not allowed');

  const b = (req.body ?? {}) as { commandId?: unknown; type?: unknown; payload?: unknown; fromAgentId?: unknown };
  const type = typeof b.type === 'string' ? b.type : '';
  const commandId = typeof b.commandId === 'string' ? b.commandId : '';
  const fromAgentId = typeof b.fromAgentId === 'string' ? b.fromAgentId : '';

  if (type !== 'OTTO_ADMIN') {
    logger.warn('swarmSignal: unhandled type', { type, commandId, fromAgentId });
    return reject(400, `unhandled type: ${type || '(none)'}`);
  }
  if (fromAgentId !== OTTO_ADMIN_SENDER) {
    logger.warn('swarmSignal: OTTO_ADMIN from an agent other than Life', { commandId, fromAgentId });
    return reject(403, `OTTO_ADMIN is accepted from ${OTTO_ADMIN_SENDER} only`);
  }
  const payload = (b.payload ?? {}) as { op?: unknown; body?: unknown };
  if (!isAdminOp(payload.op)) return reject(400, `unknown op: ${String(payload.op ?? '(none)')}`);
  const op = payload.op;

  const r = await runAdminOp(op, payload.body);
  if (r.status >= 500) {
    logger.error('swarmSignal: OTTO_ADMIN op failed', { op, commandId, status: r.status });
    return { status: r.status, body: r.body };
  }
  logger.info('swarmSignal: OTTO_ADMIN', { op, commandId, status: r.status });
  return { status: 200, body: { ok: true, reply: r.body } };
}

export const swarmSignal = hasExchange ? onRequest(
  { region: REGION, secrets: [SECRETS.swarmWebhook] },
  async (req, res) => {
    const r = await handleSwarmSignal({
      method: req.method,
      secret: req.get('x-webhook-secret'),
      runMode: req.get('x-rupert-run-mode'),
      body: req.body,
    });
    res.status(r.status).json(r.body);
  },
) : undefined;
