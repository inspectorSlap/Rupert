import { onCall } from 'firebase-functions/v2/https';
import { REGION, SECRETS, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { alarmActionCore, setAlarmCore } from '../services/alarm';
import { alarmDeps } from '../services/alarmDeps';
import { alarmTestCore } from '../services/alarmTest';

/**
 * The wake-up alarm (lib/alarm.ts). The kiosk changes its settings (under the
 * school-day cap, enforced server-side) and answers it (SNOOZE / I'M UP). The Cync secret is
 * mounted so a snooze dims the lights at once instead of at the next tick.
 */
// Room for one room-light operation (ROOM_OPERATION_BUDGET_MS, 26 s) after the action's transaction,
// so a snooze dims and I'M UP lights at once instead of waiting for the next alarmTick.
const TIMEOUT_SECONDS = 60;
const TEST_TIMEOUT_SECONDS = 90;
const OPTS = { region: REGION, secrets: [SECRETS.cync], timeoutSeconds: TIMEOUT_SECONDS };

export const setAlarm = onCall(OPTS, async (request) => {
  await requireDevice(request.auth);
  try {
    return await setAlarmCore(alarmDeps(getDb(), Date.now(), TIMEOUT_SECONDS), request.data);
  } catch (err) {
    throw toHttpsError(err);
  }
});

export const alarmAction = onCall(OPTS, async (request) => {
  await requireDevice(request.auth);
  try {
    return await alarmActionCore(alarmDeps(getDb(), Date.now(), TIMEOUT_SECONDS), request.data);
  } catch (err) {
    throw toHttpsError(err);
  }
});

/** TEST ALARM: { action: 'start' } runs the wake-up in ~30 s; { action: 'end' } restores the lights. */
export const testAlarm = onCall({ ...OPTS, timeoutSeconds: TEST_TIMEOUT_SECONDS }, async (request) => {
  await requireDevice(request.auth);
  try {
    return await alarmTestCore(alarmDeps(getDb(), Date.now(), TEST_TIMEOUT_SECONDS), request.data);
  } catch (err) {
    throw toHttpsError(err);
  }
});
