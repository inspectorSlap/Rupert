import { onCall } from 'firebase-functions/v2/https';
import { REGION, SECRETS, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError, ServiceError } from '../lib/errors';
import { COLLECTIONS } from '../lib/types';
import { CyncError, openCyncSession, parseCyncSecret } from '../lib/cync/session';
import { refreshRoomLightsCore, setRoomLightsCore, type RoomLightsDeps } from '../services/roomLights';

/**
 * Room control for the child's ceiling lights (GE Cync). The kiosk is the only caller; the callable
 * accepts a light setting and nothing else — the target group comes from the secret (see
 * lib/cync/session.ts). No LLM is involved: this is a deterministic device command.
 */
const TIMEOUT_SECONDS = 30;
const OPTS = { region: REGION, secrets: [SECRETS.cync], timeoutSeconds: TIMEOUT_SECONDS };

function deps(): RoomLightsDeps {
  const secret = parseCyncSecret(process.env[SECRETS.cync]);
  return {
    db: getDb(), room: secret.room, open: (signal) => openCyncSession(secret, { signal }),
    deadlineAtMs: Date.now() + TIMEOUT_SECONDS * 1000 - 3_000,
  };
}

/** Cync failures are expected (GE's unofficial protocol can change): log them, answer gently. */
async function handle<T>(op: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CyncError) {
      await getDb()
        .collection(COLLECTIONS.agentFailures)
        .add({ agentId: 'otto', failureType: `cync-${err.reason}`, context: { op }, error: err.message, timestamp: new Date() })
        .catch(() => {});
      throw toHttpsError(new ServiceError('failed-precondition', 'The lights are offline right now.'));
    }
    throw toHttpsError(err);
  }
}

export const setRoomLights = onCall(OPTS, async (request) => {
  await requireDevice(request.auth);
  return handle('set', () => setRoomLightsCore(deps(), request.data));
});

export const refreshRoomLights = onCall(OPTS, async (request) => {
  await requireDevice(request.auth);
  return handle('refresh', () => refreshRoomLightsCore(deps()));
});
