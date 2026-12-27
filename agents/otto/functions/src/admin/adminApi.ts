/**
 * Otto admin API — the schedule editor's server surface, for a caller that holds the shared secret.
 *
 * Auth is a shared secret in the `x-otto-admin-key` header (Secret Manager
 * `OTTO_ADMIN_KEY`), NOT a Firebase token — this is service-to-service, mirroring the
 * swarm's x-swarm-api-key pattern. Region us-central1.
 *
 * Life uses the Exchange instead. The ops themselves live in ops.ts,
 * which the SE webhook (exchange/swarmSignal.ts) runs too: one implementation.
 */
import { onRequest } from 'firebase-functions/v2/https';
import { ADMIN_OPTS as OPTS, serveAdminOp } from './adminAuth';

/** GET the current routine + day-windows, to populate the editor. */
export const adminGetConfig = onRequest(OPTS, (req, res) => serveAdminOp('getConfig', 'GET', req, res));

/** POST { routine?, schedule? } — validate and write. Nothing is written on a 400. */
export const adminSetConfig = onRequest(OPTS, (req, res) => serveAdminOp('setConfig', 'POST', req, res));
