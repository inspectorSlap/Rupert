import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { completeItemCore } from '../services/checklists';
import type { CompleteItemInput } from '../lib/types';

/**
 * Device marks a checklist item done. Optimistic UI on the kiosk; this
 * reconciles: appends to today's run (idempotent), and on full completion sets
 * completedAt and unlocks the linked gate.
 */
export const completeItem = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = request.data as Partial<CompleteItemInput> | undefined;
  if (!data?.checklistId || !data?.itemId) {
    throw new HttpsError('invalid-argument', 'checklistId and itemId are required.');
  }
  try {
    return await completeItemCore(
      getDb(),
      { checklistId: data.checklistId, itemId: data.itemId },
      new Date(),
    );
  } catch (err) {
    throw toHttpsError(err);
  }
});
