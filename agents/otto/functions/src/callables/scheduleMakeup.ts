import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { scheduleMakeupCore } from '../services/makeup';

/**
 * Device moves a skipped once-weekly class to its makeup day — swimming: "can't make Monday's
 * class" → relocate it to the makeup day this week. Device is read-only in rules;
 * this is the sanctioned write path. The fixture must carry a `makeup` config.
 */
export const scheduleMakeup = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = request.data as { fixtureId?: string; date?: string } | undefined;
  if (!data?.fixtureId || !data?.date) {
    throw new HttpsError('invalid-argument', 'fixtureId and date are required.');
  }
  try {
    return await scheduleMakeupCore(getDb(), { fixtureId: data.fixtureId, date: data.date });
  } catch (err) {
    throw toHttpsError(err);
  }
});
