import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { setHoldCore } from '../services/dayState';
import type { SetHoldInput } from '../lib/types';

/**
 * Device toggles the global "bathroom button" pause for today. While held, the kiosk stops
 * firing alarms / advancing urgency (placement is unaffected). Device is read-only in rules;
 * this is the sanctioned write path to dayState.held.
 */
export const setHold = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = request.data as Partial<SetHoldInput> | undefined;
  if (!data?.date || typeof data.held !== 'boolean') {
    throw new HttpsError('invalid-argument', 'date and held (boolean) are required.');
  }
  try {
    return await setHoldCore(getDb(), { date: data.date, held: data.held, blockId: data.blockId });
  } catch (err) {
    throw toHttpsError(err);
  }
});
