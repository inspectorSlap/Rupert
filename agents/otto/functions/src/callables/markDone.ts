import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { markDoneCore } from '../services/dayState';
import type { MarkDoneInput } from '../lib/types';

/**
 * Device marks a v2 block "already did it" (or undoes a mistap) → drops it from today's
 * compile and re-compacts the day (the "already showered" affordance). Device is
 * read-only in rules, so this is the sanctioned write path to dayState.
 */
export const markDone = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = request.data as Partial<MarkDoneInput> | undefined;
  if (!data?.date || !data?.blockId || typeof data.done !== 'boolean') {
    throw new HttpsError('invalid-argument', 'date, blockId, and done (boolean) are required.');
  }
  try {
    return await markDoneCore(getDb(), { date: data.date, blockId: data.blockId, done: data.done });
  } catch (err) {
    throw toHttpsError(err);
  }
});
