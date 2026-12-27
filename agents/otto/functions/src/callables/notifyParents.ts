import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { ServiceError, toHttpsError } from '../lib/errors';
import { notifyParentsCore } from '../services/comms';

export const notifyParents = onCall(
  { region: REGION, timeoutSeconds: 60, secrets: ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'OTTO_PARENTS'] },
  async request => {
    await requireDevice(request.auth);
    try {
      return await notifyParentsCore(getDb(), request.data, new Date());
    } catch (error) {
      if (error instanceof ServiceError) throw toHttpsError(error);
      throw new HttpsError('internal', 'Could not confirm this send. Check its status before trying again.');
    }
  },
);
