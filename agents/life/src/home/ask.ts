import { sendCommand } from '../exchange/se-client';
import { agentInUse } from '../swarm/in-use';

export const HOME_NOT_IN_USE = "Home isn't part of this Rupert: he has never reported in, so nothing was asked of him.";

/** The household's groceries or recipes, as Home answers them (agents/home/functions/src/exchange/ask.ts). Read only. */
export async function askHome(ask: 'groceries' | 'recipes', find?: unknown): Promise<string> {
  if (!await agentInUse('rupert_home')) return HOME_NOT_IN_USE;
  const words = typeof find === 'string' ? find.trim().slice(0, 80).trim() : '';
  try {
    const { reply, commandId } = await sendCommand('HOME_QUERY', { ask, ...(words ? { find: words } : {}) }, { to: 'rupert-home', timeoutMs: 30_000 });
    return reply === undefined ? JSON.stringify({ ok: false, error: `Home sent no answer (${commandId})` }) : JSON.stringify(reply);
  } catch (e: any) {
    return JSON.stringify({ ok: false, error: `Home could not be asked: ${e?.message ?? e}` });
  }
}
