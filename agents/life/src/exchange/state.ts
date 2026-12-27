import { SWARM_EXCHANGE_URL } from '../utils/constants';
import { exchangeApiKey } from './key';
import { hasExchange } from './url';

export async function readSwarmState(fetchFn: typeof fetch = fetch): Promise<{ status: number; data: unknown }> {
  if (!hasExchange) return { status: 200, data: { state: null } };
  const upstream = await fetchFn(`${SWARM_EXCHANGE_URL}/getState`, {
    headers: { 'x-swarm-api-key': await exchangeApiKey().catch(() => '') },
  });
  return { status: upstream.status, data: await upstream.json() };
}
