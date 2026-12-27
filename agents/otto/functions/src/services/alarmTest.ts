import { randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { ServiceError } from '../lib/errors';
import { COLLECTIONS } from '../lib/types';
import { RING_LIGHT, sunriseLight } from '../lib/alarm';
import { restoreInputs, type Mirror, type RoomLightsResult, type RoomLightsState } from './roomLights';
import type { AlarmDeps } from './alarm';
import { isRealAlarmActive, TEST_RESTORE_LIMIT_MS } from './alarmContext';

export const TEST_SUNRISE_MS = 30_000;
export const TEST_ABANDON_MS = 5 * 60_000;
const TEST_STEPS = [0, 2, 4, 6, 8];
const SESSIONS = COLLECTIONS.alarmTestSessions;
const currentRef = (db: Firestore) => db.collection(COLLECTIONS.alarm).doc('test');
const sessionRef = (db: Firestore, id: string) => db.collection(SESSIONS).doc(id);
const terminal = (phase: string) => phase === 'restored' || phase === 'cancelled' || phase === 'abandoned';

type TestPhase = 'capturing' | 'running' | 'restoring' | 'restored' | 'cancelled' | 'abandoned';
interface TestDoc {
  sessionId: string;
  startedAt: number;
  ringAt: number;
  phase: TestPhase;
  worker: string | null;
  restorer: string | null;
  prev: Mirror | null;
  restoreIndex: number;
  /** When restoration began; a test restoring past TEST_RESTORE_LIMIT_MS is abandoned. */
  restoringSince?: number;
  abandonedReason?: string;
}
export interface AlarmTestResult {
  ok: true;
  sessionId: string;
  phase: TestPhase;
  ringAt?: number;
  restored?: boolean;
}
export const AlarmTestSchema = z.object({ action: z.enum(['start', 'end']), sessionId: z.uuid() }).strict();
const resultOf = (test: TestDoc): AlarmTestResult => ({
  ok: true, sessionId: test.sessionId, phase: test.phase, ringAt: test.ringAt,
  restored: test.phase === 'restored',
});

function clockFor(deps: AlarmDeps): () => number {
  const start = performance.now();
  return deps.clock ?? (() => deps.now + performance.now() - start);
}

function sameLook(actual: RoomLightsState, wanted: RoomLightsState): boolean {
  if (actual.on !== wanted.on) return false;
  if (!wanted.on) return true; // An off report cannot prove the remembered colour/brightness.
  if (actual.mode !== wanted.mode || Math.abs(actual.brightness - wanted.brightness) > 6) return false;
  return wanted.mode === 'white' ? Math.abs(actual.temp - wanted.temp) <= 6
    : actual.rgb.every((value, index) => Math.abs(value - wanted.rgb[index]) <= 10);
}

/** A response's own complete observations, never expected values from its presentation mirror. */
export function confirmedTestMirror(observation: RoomLightsResult, want?: Mirror): Mirror | null {
  if (!observation.confirmed || !observation.fullyAddressable || !observation.configuredBulbs.length) return null;
  const bulbs: Mirror['bulbs'] = {};
  for (const side of observation.configuredBulbs) {
    const seen = observation.observations[side];
    if (!observation.coverage.includes(side) || !seen || seen.operationId !== observation.operationId ||
        seen.revision !== observation.revision || !Number.isFinite(seen.observedAtMs)) return null;
    if (want && (!want.bulbs[side] || !sameLook(seen.state, want.bulbs[side]))) return null;
    bulbs[side] = seen.state;
  }
  if (want && Object.keys(want.bulbs).some(side => !observation.configuredBulbs.includes(side as 'left' | 'right'))) return null;
  return { room: observation.state, bulbs };
}

function sessionGuard(deps: AlarmDeps, id: string, phase: TestPhase, owner: string, clock: () => number) {
  return async (tx: Transaction): Promise<boolean> => {
    const current = (await tx.get(currentRef(deps.db))).data();
    const test = (await tx.get(sessionRef(deps.db, id))).data() as TestDoc | undefined;
    return current?.sessionId === id && test?.phase === phase &&
      (phase === 'restoring' ? test.restorer === owner : test.worker === owner) &&
      !await isRealAlarmActive(deps.db, tx, clock());
  };
}

async function readResult(deps: AlarmDeps, id: string): Promise<AlarmTestResult> {
  const test = (await sessionRef(deps.db, id).get()).data() as TestDoc;
  return resultOf(test);
}

export async function alarmTestCore(deps: AlarmDeps, raw: unknown): Promise<AlarmTestResult> {
  const input = AlarmTestSchema.safeParse(raw);
  if (!input.success) throw new ServiceError('invalid-argument', 'A test session ID and start/end action are required.');
  return input.data.action === 'start' ? startTest(deps, input.data.sessionId) : endTest(deps, input.data.sessionId);
}

async function startTest(deps: AlarmDeps, id: string): Promise<AlarmTestResult> {
  const clock = clockFor(deps);
  const worker = randomUUID();
  const ref = sessionRef(deps.db, id);
  const claimed = await deps.db.runTransaction(async tx => {
    const existing = (await tx.get(ref)).data() as TestDoc | undefined;
    if (existing) return false; // Includes an end-before-start tombstone.
    const pointer = (await tx.get(currentRef(deps.db))).data();
    if (pointer) {
      if (typeof pointer.sessionId !== 'string') throw new ServiceError('failed-precondition', 'An older test needs operator recovery.');
      const other = (await tx.get(sessionRef(deps.db, pointer.sessionId))).data() as TestDoc | undefined;
      if (!other || !terminal(other.phase)) throw new ServiceError('failed-precondition', 'A previous test is still running or restoring.');
    }
    if (await isRealAlarmActive(deps.db, tx, clock())) throw new ServiceError('failed-precondition', 'The real alarm has priority.');
    tx.create(ref, { sessionId: id, phase: 'capturing', startedAt: deps.now, ringAt: deps.now + TEST_SUNRISE_MS,
      worker, restorer: null, prev: null, restoreIndex: 0 } satisfies TestDoc);
    tx.set(currentRef(deps.db), { sessionId: id });
    return true;
  });
  if (!claimed) return readResult(deps, id);

  const captureGuard = sessionGuard(deps, id, 'capturing', worker, clock);
  const runGuard = sessionGuard(deps, id, 'running', worker, clock);
  try {
    let prev: Mirror | null = null;
    if (deps.lights) {
      if (!deps.refreshLights) throw new ServiceError('failed-precondition', 'The lights cannot provide a restoration snapshot.');
      prev = confirmedTestMirror(await deps.refreshLights({ guard: captureGuard, priority: 'test' }));
      if (!prev) throw new ServiceError('failed-precondition', 'Both lights must report before starting a test.');
    }
    const ready = await deps.db.runTransaction(async tx => {
      if (!await captureGuard(tx)) return false;
      tx.update(ref, { phase: 'running', prev });
      // The kiosk follows this pointer and plays the sunrise now; the start call returns only at the end.
      tx.set(currentRef(deps.db), { sessionId: id, phase: 'running', ringAt: deps.now + TEST_SUNRISE_MS });
      return true;
    });
    if (!ready) return endTest(deps, id);
    if (!deps.lights) return readResult(deps, id); // Audio/screen-only test, no restoration effects.
    const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const steps = [...TEST_STEPS.map((step, index) => ({ at: deps.now + index * TEST_SUNRISE_MS / TEST_STEPS.length, light: sunriseLight(step) })),
      { at: deps.now + TEST_SUNRISE_MS, light: RING_LIGHT }];
    for (const step of steps) {
      const wait = step.at - clock();
      if (wait > 0) await sleep(wait);
      if (clock() > deps.now + TEST_SUNRISE_MS + 15_000) {
        await endTest(deps, id);
        break;
      }
      if (!await deps.db.runTransaction(runGuard)) break;
      await deps.lights(step.light, { guard: runGuard, priority: 'test' });
    }
  } catch (error) {
    await deps.onLightError?.(error);
    await endTest(deps, id);
  } finally {
    await deps.db.runTransaction(async tx => {
      const test = (await tx.get(ref)).data() as TestDoc;
      if (test.worker === worker) tx.update(ref, { worker: null });
    });
  }
  return readResult(deps, id);
}

/** Cancellation changes durable phase before waiting for the room's in-flight command. */
export async function endTest(deps: AlarmDeps, id: string): Promise<AlarmTestResult> {
  const ref = sessionRef(deps.db, id);
  const owner = randomUUID();
  const clock = clockFor(deps);
  const test = await deps.db.runTransaction(async tx => {
    const existing = (await tx.get(ref)).data() as TestDoc | undefined;
    const pointer = (await tx.get(currentRef(deps.db))).data();
    if (!existing) {
      tx.create(ref, { sessionId: id, phase: 'cancelled', startedAt: deps.now, ringAt: deps.now,
        worker: null, restorer: null, prev: null, restoreIndex: 0 } satisfies TestDoc);
      return null;
    }
    if (terminal(existing.phase) || existing.restorer) return null;
    if (pointer?.sessionId !== id) return null; // A stale end never takes a newer session's room.
    if (!existing.prev) {
      tx.update(ref, { phase: 'cancelled', worker: null });
      tx.delete(currentRef(deps.db));
      return null;
    }
    tx.update(ref, {
      phase: 'restoring', restorer: owner, worker: null,
      ...(existing.phase === 'restoring' ? {} : { restoringSince: clock() }),
    });
    return existing;
  });
  if (!test) return readResult(deps, id);
  const guard = sessionGuard(deps, id, 'restoring', owner, clock);
  const restoreStarted = clock();
  try {
    if (!deps.lights || !deps.refreshLights) return readResult(deps, id);
    // Every snapshot was admitted from side-specific evidence. Never widen a
    // one-bulb snapshot into a group write because the other side is absent.
    const inputs = Object.entries(test.prev!.bulbs).flatMap(([side, state]) =>
      restoreInputs({ room: state!, bulbs: {} }).map(input => ({ ...input, bulb: side as 'left' | 'right' })));
    for (let index = test.restoreIndex; index < inputs.length; index++) {
      // A slow provider must not consume the whole callable lifetime. Continue next end/sweep.
      if (clock() - restoreStarted >= 20_000) return readResult(deps, id);
      if (!await deps.db.runTransaction(guard)) return readResult(deps, id);
      await deps.lights(inputs[index], { guard, priority: 'test' });
      await deps.db.runTransaction(async tx => {
        if (await guard(tx)) tx.update(ref, { restoreIndex: index + 1 });
      });
    }
    if (clock() - restoreStarted >= 20_000) return readResult(deps, id);
    const seen = await deps.refreshLights({ guard, priority: 'test' });
    const verified = confirmedTestMirror(seen, test.prev!);
    await deps.db.runTransaction(async tx => {
      if (!await guard(tx)) return;
      if (verified) {
        tx.update(ref, { phase: 'restored', restorer: null });
        tx.delete(currentRef(deps.db));
      } else {
        // Controller acknowledgement without observations is not restoration. Retry the looks.
        tx.update(ref, { restoreIndex: 0 });
      }
    });
  } catch (error) {
    // Out of time is expected under a short callable: the next end or sweep continues the restore.
    if (!(error instanceof ServiceError && error.code === 'deadline-exceeded')) await deps.onLightError?.(error);
  } finally {
    await deps.db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() as TestDoc;
      if (current.restorer === owner) tx.update(ref, { restorer: null });
    });
  }
  return readResult(deps, id);
}

/**
 * Stop restoring a test: past TEST_RESTORE_LIMIT_MS, or once a real alarm is driving the lights (its
 * snapshot is stale then, and restoring it later would undo the alarm). The room is released and the
 * reason logged; the test's lights are left as they are.
 */
async function abandonTest(deps: AlarmDeps, id: string, reason: string): Promise<boolean> {
  const ref = sessionRef(deps.db, id);
  const abandoned = await deps.db.runTransaction(async tx => {
    const test = (await tx.get(ref)).data() as TestDoc | undefined;
    const pointer = (await tx.get(currentRef(deps.db))).data();
    if (!test || test.phase !== 'restoring') return false;
    tx.update(ref, { phase: 'abandoned', restorer: null, worker: null, abandonedReason: reason });
    if (pointer?.sessionId === id) tx.delete(currentRef(deps.db));
    return true;
  });
  if (abandoned) {
    await deps.db.collection(COLLECTIONS.agentFailures).add({
      agentId: 'otto', failureType: 'alarm-test-abandoned', context: { sessionId: id }, error: reason, timestamp: new Date(),
    }).catch(() => {});
  }
  return abandoned;
}

/** Resume cancelled/failed restoration, or cancel a test abandoned beyond its bounded lifetime. */
export async function sweepAbandonedTest(deps: AlarmDeps): Promise<boolean> {
  const pointer = (await currentRef(deps.db).get()).data();
  if (typeof pointer?.sessionId !== 'string') return false; // Legacy snapshots need explicit inspection.
  const test = (await sessionRef(deps.db, pointer.sessionId).get()).data() as TestDoc | undefined;
  if (!test || terminal(test.phase)) return false;
  if (test.phase === 'restoring') {
    const since = test.restoringSince ?? test.startedAt;
    if (deps.now - since >= TEST_RESTORE_LIMIT_MS) {
      return abandonTest(deps, test.sessionId, `restoring for more than ${TEST_RESTORE_LIMIT_MS / 60_000} minutes`);
    }
    const alarmLive = await deps.db.runTransaction(tx => isRealAlarmActive(deps.db, tx, deps.now));
    if (alarmLive) return abandonTest(deps, test.sessionId, 'a real alarm took the lights during restoration');
  }
  if (test.restorer || (test.phase !== 'restoring' && deps.now - test.startedAt < TEST_ABANDON_MS)) return false;
  await endTest(deps, test.sessionId);
  return true;
}
