import { settings } from '../profile/settings';
import { exchangeApiKey } from './key';
import { hasExchange } from './url';
import { randomUUID } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { getContext } from '../platform/context';
import { flush } from '../platform/flush-context';

export const SE_POST_COMMAND_URL = settings.exchangeUrl + '/postCommand';

export class ExchangeError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ExchangeError';
  }
}

export interface SendOptions {

  to: string;
  idempotencyKey?: string;
  runMode?: 'production' | 'test' | 'eval' | 'replay';
  timeoutMs?: number;

  transient?: boolean;
  fetchFn?: typeof fetch;
}

export interface SendResult<R> {
  commandId: string;
  status: string;
  reply?: R;
}

export async function sendCommand<R = unknown>(type: string, payload: Record<string, unknown>, opts: SendOptions): Promise<SendResult<R>> {
  if (!hasExchange) throw new ExchangeError(`This installation has no Exchange, so Life works alone and can't reach ${opts.to}`);
  const apiKey = await exchangeApiKey().catch(() => '');
  if (!apiKey) throw new ExchangeError('RUPERT_LIFE_SWARM_KEY unset: bind it in this function\'s secrets');
  const runMode = opts.runMode ?? (flush.active() ? 'eval' : (getContext()?.runMode as SendOptions['runMode'] | undefined)) ?? 'production';
  const idempotencyKey = opts.idempotencyKey ?? `${type.toLowerCase()}-${randomUUID()}`;
  const doFetch = opts.fetchFn ?? fetch;
  const started = Date.now();
  let res: Response;
  try {
    res = await doFetch(SE_POST_COMMAND_URL, {
      method: 'POST', ...(opts.transient ? {redirect:'error' as const} : {}),
      headers: { ...(opts.transient ? {'x-swarm-agent':'rupert-life'} : {}), 'content-type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': runMode },
      body: JSON.stringify({ type, idempotencyKey, payload, ...(opts.transient ? {mode:runMode,correlationId:randomUUID()} : {}) }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 55_000),
    });
  } catch (e: any) {
    throw new ExchangeError(`exchange unreachable for ${type}: ${e?.name === 'TimeoutError' ? 'timed out' : e?.message ?? e}`);
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new ExchangeError(`exchange refused ${type}: HTTP ${res.status} ${text.slice(0, 300)}`, res.status);
  let body: { commandId?: string; status?: string; reply?: R; error?: string };
  try {
    body = JSON.parse(text);
  } catch {
    throw new ExchangeError(`exchange answered ${type} with something other than JSON`);
  }
  if (!body.commandId) throw new ExchangeError(`exchange answered ${type} without a commandId`);
  if (body.status === 'dead') throw new ExchangeError(`${type} ${body.commandId} failed at ${opts.to}: ${body.error ?? 'no reason given'}`);
  logger.info('exchange command sent', { type, to: opts.to, commandId: body.commandId, status: body.status, ms: Date.now() - started });
  return { commandId: body.commandId, status: body.status ?? 'accepted', ...(body.reply !== undefined ? { reply: body.reply } : {}) };
}
