import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { setChoiceCore } from '../services/dayState';
import type { SetChoiceInput } from '../lib/types';

/**
 * Device flips an ambiguous ordering for today — dinner before/after practice — or
 * clears it (value: null) back to the fixture default. It
 * writes to dayState (device is read-only in rules). Nothing on the kiosk calls it yet:
 * the write path exists so a person or Rupert can drive it.
 */
export const setChoice = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = request.data as Partial<SetChoiceInput> | undefined;
  const value = data?.value ?? null;
  if (!data?.date || !data?.key) {
    throw new HttpsError('invalid-argument', 'date and key are required.');
  }
  try {
    return await setChoiceCore(getDb(), { date: data.date, key: data.key, value });
  } catch (err) {
    throw toHttpsError(err);
  }
});
