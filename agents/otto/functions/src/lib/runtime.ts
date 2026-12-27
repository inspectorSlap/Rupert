import { getApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** Deploy region — matches the swarm (us-central1). */
export const REGION = 'us-central1';

/**
 * Secret Manager secret NAMES. Bound per-function via the firebase-functions v2
 * `secrets: [...]` option and read at runtime through process.env (injected
 * after container start).
 *   lens          — how Otto reaches a model: his own agent token for the lens, or an Anthropic key when
 *                   RUPERT_OTTO_MODEL is `direct`. Never both.
 *   swarmExchange — Otto's own per-agent Exchange key: it posts commands (AGENT_STATUS_SUMMARY).
 *   cync          — the GE Cync session + the ONE group Otto may drive (the child's ceiling); written by
 *                   scripts/cync/{login,discover}.mjs, never by code. See lib/cync/session.ts.
 *   swarmWebhook  — the secret the Exchange presents (`x-webhook-secret`) when it delivers a
 *                   command to Otto's `swarmSignal` webhook (OTTO_ADMIN).
 *
 * One way to a model at a time, chosen by the installation, and no fallback from one to the other.
 */
export const SECRETS = {
  lens: process.env.RUPERT_OTTO_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN',
  swarmExchange: 'SWARM_API_KEY',
  swarmWebhook: 'SWARM_WEBHOOK_SECRET',
  // The key for the HTTP admin and skin endpoints (admin/adminAuth.ts).
  adminKey: 'OTTO_ADMIN_KEY',
  cync: 'CYNC_CREDENTIALS',
} as const;

/**
 * Admin Firestore on the DEFAULT app, created once and cached.
 *
 * We must not gate init on `getApps().length` — for an *authenticated* callable,
 * firebase-functions initializes its own (non-default) admin app to verify the
 * caller's token, so `getApps()` is already non-empty by the time our handler
 * runs. Relying on that count skips our `initializeApp()` and then a bare
 * `getFirestore()` fails with "default app does not exist". Instead we ask for
 * the default app explicitly and create it only if it isn't there.
 */
let cachedDb: Firestore | undefined;
export function getDb(): Firestore {
  if (!cachedDb) {
    let app: App;
    try {
      app = getApp(); // the '[DEFAULT]' app, if it already exists
    } catch {
      app = initializeApp(); // otherwise create it
    }
    cachedDb = getFirestore(app);
  }
  return cachedDb;
}
