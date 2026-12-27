import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { addNoteCore } from '../services/notes';

/** The child posts an immutable note. Its ID lets the kiosk recover an ambiguous save. */
export const addNote = onCall({ region: REGION }, async (request) => {
  const auth = request.auth;
  await requireDevice(auth);
  if (!auth) throw new HttpsError('unauthenticated', 'This action is only available to the Otto kiosk device.');
  try {
    return await addNoteCore(getDb(), auth.uid, request.data);
  } catch (err) {
    throw toHttpsError(err);
  }
});
