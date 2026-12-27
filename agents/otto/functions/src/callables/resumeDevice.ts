import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { verifyDeviceResume } from '../lib/device-enrollment';
import { NOT_ENROLLED_DETAILS } from '../lib/device-marker';
import { REGION, getDb } from '../lib/runtime';
import { DEVICE_CLAIM } from '../lib/types';

/**
 * Give the enrolled kiosk a new Firebase session from its resume secret. Firebase Auth drops a stored
 * session on some refresh errors at start-up; this is how the kiosk comes back without a parent's code.
 * Only the active UID with its current secret gets a token: a revoke or a newer enrollment ends it.
 */
// Public like every kiosk callable (the Firebase default for onCall), stated so a deploy can't drop it.
export const resumeDevice = onCall({ region: REGION, invoker: 'public' }, async (request) => {
  const uid: unknown = request.data?.uid;
  if (!await verifyDeviceResume(getDb(), uid, request.data?.resume)) {
    throw new HttpsError('permission-denied', 'This kiosk is no longer enrolled.', NOT_ENROLLED_DETAILS);
  }
  const kiosk = uid as string;
  const claims = { [DEVICE_CLAIM.key]: DEVICE_CLAIM.value };
  try {
    const auth = getAuth();
    const user = await auth.getUser(kiosk).catch((error: { code?: string }) => {
      if (error?.code === 'auth/user-not-found') return null;
      throw error;
    });
    if (!user) await auth.createUser({ uid: kiosk });
    if (user?.customClaims?.[DEVICE_CLAIM.key] !== DEVICE_CLAIM.value) await auth.setCustomUserClaims(kiosk, claims);
    return { token: await auth.createCustomToken(kiosk, claims) };
  } catch {
    throw new HttpsError('unavailable', 'The kiosk session could not be restored right now.');
  }
});
