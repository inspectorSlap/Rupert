import { createHash } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { RETENTION, expireAfter } from './retention';
import { z } from 'zod';

import { GoogleAuth } from 'google-auth-library';

const inquiry = z.strictObject({
  requestId: z.string().uuid(),
  query: z.string().trim().min(1),
});
const answer = z.strictObject({
  requestId: z.string().uuid(),
  transient: z.literal(true),
  columns: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string().nullable())),
});
export function authenticatedReceiver(
  url: string,
  { timeoutMs = 290000, verifyAtReceiver = false } = {},
) {
  const endpoint = new URL(url);
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.href !== url ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw Error('Expected a trusted HTTPS receiver');
  return async (body: object) => {
    const client = await new GoogleAuth().getIdTokenClient(url);
    const token = await client.idTokenProvider.fetchIdToken(url);
    const r = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...(verifyAtReceiver ? { 'x-serverless-authorization': `Bearer ${token}` } : {}),
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const { error } = ((await r.json().catch(() => null)) ?? {}) as { error?: unknown };
      throw Error(typeof error === 'string' ? error.slice(0, 1000) : 'Receiver refused request');
    }
    return r.json();
  };
}

export const pythonRequest = z.strictObject({
  requestId: z.string().uuid(),
  scriptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  inputs: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), z.unknown()),
});
const pythonReply = z.strictObject({ requestId: z.string().uuid(), result: z.record(z.unknown()) });

export function forwardPython(payload: z.infer<typeof pythonRequest>, key: string, mode: string) {
  return relay('rupert-pm', key, mode, async (commandId) => {
    const send = authenticatedReceiver(process.env.LIFE_COMPUTE_URL ?? '', {
      verifyAtReceiver: true,
    });
    const response = await send({
      type: 'PYTHON_REQUEST',
      commandId,
      fromAgentId: 'rupert-pm',
      payload,
    });
    const { reply } = z.strictObject({ ok: z.literal(true), reply: pythonReply }).parse(response);
    if (reply.requestId !== payload.requestId) throw Error('Unmatched compute reply');
    return reply;
  });
}

export async function forwardAnalytics(raw: unknown, key: string, mode: string) {
  const payload = inquiry.parse(raw);
  return relay('rupert-life', key, mode, async (commandId) => {
    const send = authenticatedReceiver(process.env.PM_ANALYTICS_URL ?? '');
    const response = await send({
      type: 'BIGQUERY_QUERY',
      commandId,
      fromAgentId: 'rupert-life',
      payload,
    });
    const { reply } = z.object({ ok: z.literal(true), reply: answer }).parse(response);
    if (reply.requestId !== payload.requestId) throw Error('Wrong PM reply');
    return reply;
  });
}

async function relay(
  sender: string,
  key: string,
  mode: string,
  deliver: (id: string) => Promise<unknown>,
) {
  const commandId = createHash('sha256')
    .update(JSON.stringify([sender, mode, key]))
    .digest('hex');
  const db = getFirestore();
  const receipt = db.collection('pmReceipts').doc(commandId);
  const claimed = await db.runTransaction(async (tx) => {
    if ((await tx.get(receipt)).exists) return false;
    tx.create(receipt, {
      status: 'accepted',
      expireAt: expireAfter(Date.now(), RETENTION.commandSettled),
    });
    return true;
  });
  if (!claimed) return { commandId, status: 'duplicate' };
  try {
    const reply = await deliver(commandId);
    await receipt.update({ status: 'done' });
    return { commandId, status: 'done', reply };
  } catch (error) {
    await receipt.update({ status: 'dead' });
    // The caller gets the reason. The receipt doesn't keep it: it can quote the query.
    return { commandId, status: 'dead', error: error instanceof Error ? error.message : String(error) };
  }
}
