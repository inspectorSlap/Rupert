/**
 * Otto on the Swarm Exchange — the only channel between agents.
 *
 * Otto posts commands with its own key (`SWARM_API_KEY`, read and rotated in key.ts) and receives them on its `swarmSignal` webhook
 * (swarmSignal.ts). The exchange records every hop on the lens itself, so Otto stamps nothing.
 */
import { exchangeApiKey } from './key';
import { EXCHANGE_URL } from './url';

export { EXCHANGE_URL };

/** Otto's own agentId on the exchange. Health payloads use the underscore form (`rupert_otto`). */
export const OTTO_AGENT_ID = 'rupert-otto';

export interface PostResult {
  commandId: string;
  status: string;
  reply?: unknown;
}

/**
 * POST one command. Returns the exchange's answer, or throws with its status. The exchange cold-boots
 * (minInstances 0) and can drop the first call, so a failed post is tried once more.
 */
export async function postCommand(
  type: string,
  idempotencyKey: string,
  payload: Record<string, unknown>,
  opts: { runMode?: string; fetchFn?: typeof fetch; retryDelayMs?: number } = {},
): Promise<PostResult> {
  const apiKey = await exchangeApiKey();
  const doFetch = opts.fetchFn ?? fetch;
  let lastError = '';
  for (const wait of [0, opts.retryDelayMs ?? 4_000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await doFetch(`${EXCHANGE_URL}/postCommand`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-swarm-api-key': apiKey,
          'x-rupert-run-mode': opts.runMode ?? 'production',
        },
        body: JSON.stringify({ type, idempotencyKey, payload }),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (res.ok) {
        const j = JSON.parse(text) as PostResult;
        if (!j.commandId) throw new Error('exchange answered without a commandId');
        return j;
      }
      lastError = `HTTP ${res.status}: ${text.slice(0, 200)}`;
    } catch (err) {
      lastError = (err as Error).message;
    }
  }
  throw new Error(`postCommand ${type} failed: ${lastError}`);
}
