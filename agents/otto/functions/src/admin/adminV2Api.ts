/**
 * Otto admin API — Schedule v2, runtime signals (dayState), and nudges, behind a shared
 * `x-otto-admin-key`.
 *
 * Life uses the Exchange instead. The ops themselves live in ops.ts,
 * which the webhook (exchange/swarmSignal.ts) runs too: one implementation.
 */
import { onRequest } from 'firebase-functions/v2/https';
import { ADMIN_OPTS as OPTS, serveAdminOp } from './adminAuth';

/** GET → the full v2 source and the revision used to prepare a replacement. */
export const adminGetSchedule = onRequest(OPTS, (req, res) => serveAdminOp('getSchedule', 'GET', req, res));

/** POST { expectedRevision, tz?, baseline?, fixtures?, occurrences?, oneoffs? }. */
export const adminSetSchedule = onRequest(OPTS, (req, res) => serveAdminOp('setSchedule', 'POST', req, res));

/** POST { date } → the compiled day (phases + flags), exactly as the kiosk sees it. */
export const adminPreviewDay = onRequest(OPTS, (req, res) => serveAdminOp('previewDay', 'POST', req, res));

/** POST { context, from, text, cta?, date? } — send a tile nudge (parent or Otto). */
export const adminSendNudge = onRequest(OPTS, (req, res) => serveAdminOp('sendNudge', 'POST', req, res));

/** POST { date, done?, choices? } — set today's runtime signals (already-showered, flips). */
export const adminSetDayState = onRequest(OPTS, (req, res) => serveAdminOp('setDayState', 'POST', req, res));
