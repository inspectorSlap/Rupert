import * as logger from 'firebase-functions/logger';
import { getWatchState, WatchState } from '../firestore/db';
import { setupGmailWatch } from './watch';
import { sendSystemAlert } from '../gchat/notify';
import { settings } from '../profile/settings';

export const WATCH_ALERT_DOC = 'gmail-watch';
const ALERT_THROTTLE_MS = 60 * 60 * 1000;
export const REARM_LEAD_MS = 48 * 60 * 60 * 1000;

export type WatchDecision = { action: 'ok' | 'rearm' | 'missing'; msToExpiry: number | null };

export function watchRearmDecision(
  state: Pick<WatchState, 'expiration'> | null,
  nowMs: number,
  leadMs: number = REARM_LEAD_MS,
): WatchDecision {
  if (!state?.expiration) return { action: 'missing', msToExpiry: null };
  const expMs = Date.parse(state.expiration);
  if (Number.isNaN(expMs)) return { action: 'missing', msToExpiry: null };
  const msToExpiry = expMs - nowMs;
  return { action: msToExpiry <= leadMs ? 'rearm' : 'ok', msToExpiry };
}

function fmtMs(ms: number | null): string {
  if (ms == null) return 'unknown';
  const abs = Math.abs(ms);
  const h = Math.round(abs / 3.6e6);
  return ms <= 0 ? `expired ${h}h ago` : `${h}h to expiry`;
}

export async function monitorGmailWatch(nowMs: number = Date.now()): Promise<WatchDecision> {
  const state = await getWatchState();
  const decision = watchRearmDecision(state, nowMs);
  const healthy = decision.action === 'ok';

  let rearmed = false;
  let rearmError: string | undefined;
  if (!healthy) {
    try {
      await setupGmailWatch();
      rearmed = true;
      logger.warn('gmail watch: re-armed by watch-health', { reason: decision.action, msToExpiry: decision.msToExpiry });
    } catch (e: any) {
      rearmError = e?.message ?? String(e);
      logger.error('gmail watch: auto re-arm FAILED', { reason: decision.action, err: rearmError });
    }
  }

  try {
    const { db, admin } = await import('../firestore/admin');
    const ref = db.collection('systemAlerts').doc(WATCH_ALERT_DOC);

    const action = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? (snap.data() as any) : {};
      const wasDegraded = data.state === 'degraded';
      const lastMs = data.lastAlertedAt?.toMillis?.() ?? 0;

      if (!healthy) {
        const throttled = wasDegraded && (Date.now() - lastMs) < ALERT_THROTTLE_MS;
        tx.set(ref, {
          state: 'degraded',
          reason: decision.action,
          rearmed,
          rearmError: rearmError ?? null,
          lastCheckedAt: admin.firestore.FieldValue.serverTimestamp(),
          ...(throttled ? {} : { lastAlertedAt: admin.firestore.FieldValue.serverTimestamp() }),
          ...(wasDegraded ? {} : { degradedSince: admin.firestore.FieldValue.serverTimestamp() }),
        }, { merge: true });
        return throttled ? 'none' : 'alert';
      }

      tx.set(ref, {
        state: 'healthy',
        reason: null,
        rearmError: null,
        lastCheckedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      return wasDegraded ? 'recovered' : 'none';
    });

    if (action === 'alert') {
      const detail = decision.action === 'missing'
        ? 'No Gmail watch is registered (no expiry on record).'
        : `The Gmail push watch is ${fmtMs(decision.msToExpiry)}.`;
      await sendSystemAlert(
        rearmed ? 'Gmail watch was lapsing — re-armed automatically' : 'Gmail watch lapsing — AUTO RE-ARM FAILED',
        `${detail}\n\n` +
        (rearmed
          ? 'watch-health re-armed it (cursor preserved), so inbound intake keeps flowing. ' +
            'No action needed unless this repeats — a repeat means the daily renewWatch is not running.'
          : `Auto re-arm FAILED: ${(rearmError ?? 'unknown').slice(0, 200)}\n\n` +
            'Intake is at risk of going dark. Follow the Firebase operator ID-token runbook, then run ' +
            "`pm_operator_request setupWatch '{}'`. " +
            `${settings.deployment.recoveryRunbookUrl}\n` +
            'If the Gmail credential is the cause, run `npm run setup:oauth` in Rupert/functions and deploy.'),
        rearmed ? 'warning' : 'critical',
      );
      logger.error('gmail watch: DEGRADED', { reason: decision.action, rearmed, rearmError });
    } else if (action === 'recovered') {
      await sendSystemAlert(
        'Gmail watch healthy again',
        'The Gmail push watch is valid and comfortably ahead of expiry. Inbound intake is normal.',
        'info',
      );
      logger.info('gmail watch: RECOVERED');
    }
  } catch (e: any) {
    logger.warn('gmail watch: monitor bookkeeping failed', { err: e?.message });
  }

  return decision;
}
