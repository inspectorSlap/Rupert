import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { skipBlockCore } from '../services/dayState';
import type { SkipBlockInput } from '../lib/types';

/**
 * Device skips a soft block for today ("not doing homework") or undoes it → drops it from
 * today's compile and re-compacts, recorded as *skipped* (distinct from done, so Otto never
 * implies it was completed). Device is read-only in rules; this is the sanctioned write path.
 */
export const skipBlock = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = request.data as Partial<SkipBlockInput> | undefined;
  if (!data?.date || !data?.blockId || typeof data.skip !== 'boolean') {
    throw new HttpsError('invalid-argument', 'date, blockId, and skip (boolean) are required.');
  }
  try {
    return await skipBlockCore(getDb(), { date: data.date, blockId: data.blockId, skip: data.skip });
  } catch (err) {
    throw toHttpsError(err);
  }
});
