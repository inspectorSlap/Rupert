import { OAuth2Client } from 'google-auth-library';
import { onRequest } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { RUNTIME_OPTIONS } from '../config';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import approvals from './approved-scripts.json';
import { handlePmCompute } from './pm-compute';

const invoker = process.env.LIFE_COMPUTE_EXCHANGE_INVOKER;
const audience = process.env.LIFE_COMPUTE_URL;
if (invoker && !/^[a-z][a-z0-9-]+@[a-z][a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(invoker))
  throw Error('Dedicated Exchange identity required');
const tokens = new OAuth2Client();
const envelope = z.strictObject({
  type: z.literal('PYTHON_REQUEST'),
  fromAgentId: z.literal('rupert-pm'),
  commandId: z.string().regex(/^[a-f0-9]{64}$/),
  payload: z.object({ requestId: z.string().uuid() }).passthrough(),
});
const key = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const grant = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  pm: z.strictObject({ inputs: z.array(key), fields: z.array(key).min(1) }),
});

// This receiver accepts only the Exchange service account, including when a
// project-level invoker role would otherwise permit a different identity.
export const lifePmCompute = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, invoker: invoker ? [invoker] : 'private', cors: false },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer (\S+)$/.exec(req.get('authorization') ?? '')?.[1];
    if (req.method !== 'POST' || !token || !invoker || !audience) {
      res.sendStatus(403);
      return;
    }
    const claims = await tokens
      .verifyIdToken({ idToken: token, audience })
      .then((t) => t.getPayload())
      .catch(() => null);
    if (claims?.email !== invoker || claims.email_verified !== true) {
      res.sendStatus(403);
      return;
    }
    const parsed = envelope.safeParse(req.body);
    if (!parsed.success || req.rawBody.length > 70000) {
      res.sendStatus(400);
      return;
    }
    const { fromAgentId, payload, commandId } = parsed.data;
    try {
      const result = await handlePmCompute(fromAgentId, payload, async (job) => {
        const entry = grant.safeParse((approvals as Record<string, unknown>)[job.scriptId]);
        if (!entry.success || entry.data.sha256 !== job.sha256) return null;
        const { inputs, fields } = entry.data.pm;
        if (
          new Set(inputs).size !== inputs.length ||
          Object.keys(job.inputs).length !== inputs.length ||
          !inputs.every((k) => Object.prototype.hasOwnProperty.call(job.inputs, k))
        )
          return null;
        // Atomically consume the request before execution, including across retries.
        await db.collection(COL.pmComputeReceipts).doc(job.requestId).create({
          commandId,
          sha256: job.sha256,
          at: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { fields };
      });
      res.json({ ok: true, reply: { requestId: payload.requestId, result } });
    } catch {
      res.status(403).json({ ok: false });
    }
  },
);
