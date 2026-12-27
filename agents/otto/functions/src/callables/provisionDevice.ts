import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { activateDeviceEnrollment, enrollmentCaller, redeemDeviceEnrollment } from '../lib/device-enrollment';
import { REGION, getDb } from '../lib/runtime';
import { DEVICE_CLAIM } from '../lib/types';

/**
 * Redeem an operator-issued code once and mint a Firebase kiosk session, plus the kiosk's resume
 * secret (`resumeDevice` trades it for a new session if the Firebase one is ever lost).
 */
export const provisionDevice = onCall({ region: REGION, invoker: 'public' }, async (request) => {
  const db = getDb();
  const redeemed = await redeemDeviceEnrollment(db, request.data?.code, enrollmentCaller(request.rawRequest));
  if (redeemed === 'limited') throw new HttpsError('resource-exhausted', 'Too many wrong codes from here. Wait a while, then try again.');
  const uid = redeemed;
  if (!uid) throw new HttpsError('permission-denied', 'Invalid, expired, or already used enrollment code.');

  let token: string;
  try {
    const auth = getAuth();
    await auth.createUser({ uid });
    const claims = { [DEVICE_CLAIM.key]: DEVICE_CLAIM.value };
    await auth.setCustomUserClaims(uid, claims);
    token = await auth.createCustomToken(uid, claims);
  } catch {
    throw new HttpsError('unavailable', 'Kiosk enrollment could not finish. Ask an operator for a new code.');
  }

  const resume = await activateDeviceEnrollment(db, uid);
  if (!resume) {
    throw new HttpsError('permission-denied', 'This kiosk enrollment is no longer current. Ask an operator for a new code.');
  }
  return { token, uid, resume };
});
