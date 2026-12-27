import { z } from 'zod';

type Credentials = { id: string; key: string };
const command = z.strictObject({
  type: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  idempotencyKey: z.string().min(1).max(120),
  correlationId: z.uuid(),
  mode: z.enum(['production', 'test', 'eval']),
  payload: z.unknown(),
});
type Command = z.infer<typeof command>;

function trustedEndpoint(url: string) {
  const u = new URL(url);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('Use HTTPS or loopback');
  return u.href.replace(/\/$/, '');
}
async function post(url: string, headers: Record<string, string>, body: unknown) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error('Request failed: ' + response.status);
  return response.json();
}
export function connect(endpoint: string, c: Credentials) {
  return {
    send: (command: Command) =>
      post(
        trustedEndpoint(endpoint) + '/postCommand',
        { 'x-swarm-agent': c.id, 'x-swarm-api-key': c.key, 'x-rupert-run-mode': command.mode },
        command,
      ),
  };
}
