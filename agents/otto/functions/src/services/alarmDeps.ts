import type { Firestore } from 'firebase-admin/firestore';
import { SECRETS } from '../lib/runtime';
import { COLLECTIONS } from '../lib/types';
import { openCyncSession, parseCyncSecret } from '../lib/cync/session';
import { refreshRoomLightsCore, setRoomLightsCore } from './roomLights';
import type { AlarmDeps } from './alarm';

/**
 * Production wiring: the alarm drives the lights through the same core the Room screen uses
 * (setRoomLightsCore — the child's group only, mirrored to roomLights/current). With no usable Cync
 * secret the alarm still runs, lights-free; light failures land in agentFailures.
 */
export function alarmDeps(db: Firestore, now: number, timeoutSeconds?: number): AlarmDeps {
  const start = performance.now();
  const clock = () => now + Math.floor(performance.now() - start);
  // One deadline for the whole invocation, a few seconds inside the platform's timeout.
  const deadlineAtMs = timeoutSeconds === undefined ? undefined : now + timeoutSeconds * 1000 - 3_000;
  const log = async (err: unknown) => {
    await db
      .collection(COLLECTIONS.agentFailures)
      .add({ agentId: 'otto', failureType: 'alarm-lights', error: err instanceof Error ? err.message : String(err), timestamp: new Date() })
      .catch(() => {});
  };
  let secret;
  try {
    secret = parseCyncSecret(process.env[SECRETS.cync]);
  } catch (err) {
    return { db, now, clock, deadlineAtMs, onLightError: log };
  }
  const room = { db, room: secret.room, open: (signal?: AbortSignal) => openCyncSession(secret, { signal }) };
  return {
    db,
    now,
    clock,
    deadlineAtMs,
    lights: (target, { guard, priority = 'alarm' }) =>
      setRoomLightsCore({ ...room, guard, priority, now: clock, deadlineAtMs }, target, priority === 'test' ? 'alarm-test' : 'alarm'),
    refreshLights: ({ guard, priority = 'alarm' }) => refreshRoomLightsCore({ ...room, guard, priority, now: clock, deadlineAtMs }),
    onLightError: log,
  };
}
