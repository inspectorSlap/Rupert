import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION } from '../lib/runtime';
import { requireDevice } from '../lib/auth';

/** Token awards stay unavailable to the kiosk until earning rules are implemented. */
export const awardTokens = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  throw new HttpsError('failed-precondition', 'Kiosk token awards are unavailable.');
});
