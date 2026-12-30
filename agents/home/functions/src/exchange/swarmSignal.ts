// What the Exchange delivers to RupertHome. One thing is taken: HOME_QUERY, a question from Life about the groceries or the
// recipes. It is answered in the same call and changes nothing. Ported from Otto functions/src/exchange/swarmSignal.ts. The Exchange records the hop itself.
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AskSchema, type Ask } from './ask';
import { acceptedWebhookSecrets } from './key';

/** The only agent that may ask. */
export const ASKER = 'rupert-life';

export interface SignalRequest { method: string; secret: string | undefined; body: unknown }
export interface SignalResponse { status: number; body: Record<string, unknown> }
export interface SignalDeps { answer: (ask: Ask) => Promise<unknown>; secrets?: (incoming: string) => Promise<string[]> }

const Delivery = z.object({ type: z.string(), fromAgentId: z.string().optional(), payload: z.unknown() });
const refuse = (status: number, error: string): SignalResponse => ({ status, body: { ok: false, error } });

/** Constant-time compare with the newest webhook secret and the one before it. */
async function authorized(presented: string | undefined, secrets: NonNullable<SignalDeps['secrets']>): Promise<boolean> {
  const got = presented?.trim();
  if (!got) return false;
  const a = Buffer.from(got);
  return (await secrets(got)).some((s) => { const b = Buffer.from(s); return a.length === b.length && timingSafeEqual(a, b); });
}

/** The webhook, transport-free. A question we don't understand is refused, so the asker is told why. */
export async function handleSwarmSignal(req: SignalRequest, deps: SignalDeps): Promise<SignalResponse> {
  if (!(await authorized(req.secret, deps.secrets ?? acceptedWebhookSecrets))) return refuse(401, 'unauthorized');
  if (req.method !== 'POST') return refuse(405, 'method not allowed');
  const said = Delivery.safeParse(req.body);
  if (!said.success || said.data.type !== 'HOME_QUERY') return refuse(400, 'not a message we take');
  if (said.data.fromAgentId !== ASKER) return refuse(403, `HOME_QUERY is accepted from ${ASKER} only`);
  const ask = AskSchema.safeParse(said.data.payload);
  if (!ask.success) return refuse(400, 'not a question we know');
  return { status: 200, body: { ok: true, reply: await deps.answer(ask.data) } };
}
