import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { isActiveDevice } from './device-enrollment';
import { NOT_ENROLLED_DETAILS } from './device-marker';
import { getDb } from './runtime';
import { DEVICE_CLAIM } from './types';

type Auth = CallableRequest['auth'];

/**
 * Require the enrolled Otto kiosk UID and its durable Firebase claim.
 * Every device-invocable callable calls this first.
 */
export async function requireDevice(auth: Auth): Promise<void> {
  // No token at all can be the client's own refresh failing on a network blip, so the kiosk retries it;
  // a token that is not the enrolled kiosk is a definite no, which is what returns it to enrollment.
  if (!auth) throw new HttpsError('unauthenticated', 'This action is only available to the Otto kiosk device.');
  if (auth.token[DEVICE_CLAIM.key] !== DEVICE_CLAIM.value) {
    throw new HttpsError('permission-denied', 'This action is only available to the Otto kiosk device.', NOT_ENROLLED_DETAILS);
  }
  if (!await isActiveDevice(getDb(), auth.uid)) {
    throw new HttpsError('permission-denied', 'This kiosk is no longer enrolled.', NOT_ENROLLED_DETAILS);
  }
}

/** Require a parent user (custom claim role == "parent"). For future parent tooling. */
export function requireParent(auth: Auth): void {
  if (!auth || auth.token['role'] !== 'parent') {
    throw new HttpsError('permission-denied', 'Parent access required.');
  }
}
