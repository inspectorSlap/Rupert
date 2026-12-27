import * as logger from 'firebase-functions/logger';
import { getGmailClient } from './auth';
import { sendSystemAlert } from '../gchat/notify';

export const CREDENTIAL_ALERT_DOC = 'gmail-credential';
const ALERT_THROTTLE_MS = 60 * 60 * 1000;

export interface CredentialCheck {
  ok: boolean;
  error?: string;
  checkedAt: string;
}

export async function checkGmailCredential(): Promise<CredentialCheck> {
  const checkedAt = new Date().toISOString();
  try {
    const client = getGmailClient();
    const res = await client.getAccessToken();
    if (!res?.token) {
      return { ok: false, error: 'refresh returned no access token', checkedAt };
    }
    return { ok: true, checkedAt };
  } catch (e: any) {
    const code = e?.response?.data?.error ?? e?.message ?? 'unknown';
    const desc = e?.response?.data?.error_description;
    return { ok: false, error: desc ? `${code}: ${desc}` : String(code), checkedAt };
  }
}

export async function monitorGmailCredential(): Promise<CredentialCheck> {
  const result = await checkGmailCredential();

  try {
    const { db, admin } = await import('../firestore/admin');
    const ref = db.collection('systemAlerts').doc(CREDENTIAL_ALERT_DOC);

    const action = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? (snap.data() as any) : {};
      const wasDegraded = data.state === 'degraded';
      const lastMs = data.lastAlertedAt?.toMillis?.() ?? 0;

      if (!result.ok) {
        const throttled = wasDegraded && (Date.now() - lastMs) < ALERT_THROTTLE_MS;
        tx.set(ref, {
          state: 'degraded',
          lastError: result.error ?? 'unknown',
          lastCheckedAt: admin.firestore.FieldValue.serverTimestamp(),
          ...(throttled ? {} : { lastAlertedAt: admin.firestore.FieldValue.serverTimestamp() }),
          ...(wasDegraded ? {} : { degradedSince: admin.firestore.FieldValue.serverTimestamp() }),
        }, { merge: true });
        return throttled ? 'none' : 'alert';
      }

      tx.set(ref, {
        state: 'healthy',
        lastCheckedAt: admin.firestore.FieldValue.serverTimestamp(),
        lastError: null,
      }, { merge: true });
      return wasDegraded ? 'recovered' : 'none';
    });

    if (action === 'alert') {
      await sendSystemAlert(
        'Google credential REJECTED — Gmail + Calendar are down',
        `The shared OAuth refresh token is being rejected: ${(result.error ?? 'unknown').slice(0, 200)}\n\n` +
        `This one credential backs inbound mail classification, drafting, calendar reads ` +
        `and meeting booking — all of them are failing right now.\n\n` +
        `Fix: run \`npm run setup:oauth\` in Rupert/functions (it writes the new Secret ` +
        `Manager version itself), then DEPLOY — the functions pin the old secret version ` +
        `until a deploy re-pins it. Do not run setupWatch first; renewing the watch no ` +
        `longer resets the cursor, but the deploy is what restores service.`,
        'critical',
      );
      logger.error('gmail credential: DEGRADED', { error: result.error });
    } else if (action === 'recovered') {
      await sendSystemAlert(
        'Google credential restored — Gmail + Calendar are back',
        'The OAuth refresh token is being accepted again. Inbound mail, drafting and ' +
        'calendar are operating normally.',
        'info',
      );
      logger.info('gmail credential: RECOVERED');
    }
  } catch (e: any) {
    logger.warn('gmail credential: monitor bookkeeping failed', { err: e?.message, ok: result.ok });
  }

  return result;
}
