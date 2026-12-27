import { onCall } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { COLLECTIONS, SINGLETON_IDS, type HeartbeatInput } from '../lib/types';

/**
 * Called by the kiosk every HEARTBEAT_INTERVAL_MS (kiosk/src/lib/heartbeat.ts).
 * Stamps deviceState/kiosk; `online` is set true here and flipped back to false
 * by evaluateSchedules when the heartbeat goes stale (STALE_HEARTBEAT_MS,
 * services/schedules.ts), and Otto's status report reads the same stamp.
 */
export const heartbeat = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  const data = (request.data ?? {}) as Partial<HeartbeatInput>;
  try {
    await getDb()
      .collection(COLLECTIONS.deviceState)
      .doc(SINGLETON_IDS.deviceState)
      .set(
        {
          lastHeartbeat: FieldValue.serverTimestamp(),
          appVersion: data.appVersion ?? '',
          uptime: data.uptime ?? 0,
          chromiumVersion: data.chromiumVersion ?? '',
          ip: request.rawRequest.ip ?? '',
          online: true,
        },
        { merge: true },
      );
    return { ok: true };
  } catch (err) {
    throw toHttpsError(err);
  }
});
