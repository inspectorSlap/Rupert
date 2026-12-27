// RupertHome on the Swarm Exchange, the only channel between agents. Ported from Otto functions/src/exchange/client.ts.
// The exchange records every hop on the lens itself, so RupertHome stamps nothing.
import { z } from 'zod';
import { exchangeApiKey } from './key';
import { EXCHANGE_URL } from './url';

/** Our agent id on the exchange. Health payloads use the underscore form (exchange/status.ts). */
export const AGENT_ID = 'rupert-home';

// `dead` is an HTTP 200: the exchange took the command and the target didn't (RupertSwarmExchange `delivery`).
const PostResultSchema = z.object({ commandId: z.string().min(1), status: z.string(), error: z.string().optional(), reply: z.unknown().optional() });
export type PostResult = z.infer<typeof PostResultSchema>;

export interface PostOpts { fetchFn?: typeof fetch; retryDelayMs?: number; apiKey?: () => Promise<string> }

/** POST one command. Throws when the exchange refuses it or its target didn't take it. The exchange can cold-start and
 *  drop a first call, so an unanswered or 5xx post is tried once more under the same key, which the exchange de-dupes. */
export async function postCommand(type: string, idempotencyKey: string, payload: Record<string, unknown>, opts: PostOpts = {}): Promise<PostResult> {
  const doFetch = opts.fetchFn ?? fetch;
  const key = await (opts.apiKey ?? exchangeApiKey)();
  let lastError = '';
  for (const wait of [0, opts.retryDelayMs ?? 4_000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    let res: Response;
    try {
      res = await doFetch(`${EXCHANGE_URL}/postCommand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': key, 'x-rupert-run-mode': 'production' },
        body: JSON.stringify({ type, idempotencyKey, payload }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) { lastError = (err as Error).message; continue; }
    if (!res.ok) {
      lastError = `HTTP ${res.status}`;
      if (res.status < 500) break;   // refused: a second try would be refused too
      continue;
    }
    const parsed = PostResultSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new Error(`postCommand ${type}: the exchange's answer was not understood`);
    if (parsed.data.status === 'dead') throw new Error(`postCommand ${type}: not delivered (${(parsed.data.error ?? 'no reason').slice(0, 200)})`);
    return parsed.data;
  }
  throw new Error(`postCommand ${type} failed: ${lastError}`);
}
