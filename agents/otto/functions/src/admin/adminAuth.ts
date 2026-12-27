/**
 * Shared auth + transport for the Otto admin API. A shared
 * secret in `x-otto-admin-key` (Secret Manager `OTTO_ADMIN_KEY`), service-to-service —
 * NOT a Firebase token.
 *
 * Life uses the Exchange instead (OTTO_ADMIN), and nothing in this repository calls these. They and
 * the webhook (exchange/swarmSignal.ts) run the same ops (ops.ts).
 */
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { REGION } from '../lib/runtime';
import { runAdminOp, type OttoAdminOp } from './ops';

export const ADMIN_OPTS = { region: REGION, secrets: ['OTTO_ADMIN_KEY'] };

/** Constant-time compare of the presented key against the secret (both trimmed). */
export function authorized(req: Request): boolean {
  const secret = process.env.OTTO_ADMIN_KEY?.trim();
  const got = req.get('x-otto-admin-key')?.trim();
  if (!secret || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** One admin endpoint: auth, then the method, then the op (ops.ts) — its status and body as they are. */
export async function serveAdminOp(op: OttoAdminOp, method: 'GET' | 'POST', req: Request, res: Response): Promise<void> {
  if (!authorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  if (req.method !== method) {
    res.status(405).json({ ok: false, error: 'method not allowed' });
    return;
  }
  const r = await runAdminOp(op, req.body);
  res.status(r.status).json(r.body);
}
