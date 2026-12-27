import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { TONE_RGB, type BulbState } from '../../src/lib/cync/protocol';
import type { CyncRoom, CyncSession } from '../../src/lib/cync/session';
import { refreshRoomLightsCore, setRoomLightsCore, type RoomLightsDeps } from '../../src/services/roomLights';

const room: CyncRoom = {
  homeId: 11, groupId: 32_774, name: 'Fixture room',
  controllers: [1, 2],
  bulbs: [{ name: 'Left', side: 'left', meshIndex: 5 }, { name: 'Right', side: 'right', meshIndex: 6 }],
};
const LEFT: BulbState = { meshIndex: 5, on: true, brightness: 60, tone: TONE_RGB, rgb: [0, 0, 255] };
const RIGHT: BulbState = { meshIndex: 6, on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] };
const now = () => Date.parse('2026-11-20T21:00:00Z');

let app: App;
let db: Firestore;
const lock = () => db.collection('roomLightOperations').doc('current');
const mirror = () => db.collection('roomLights').doc('current');
function deferred<T>() {
  let resume!: (value: T) => void;
  const promise = new Promise<T>(resolve => { resume = resolve; });
  return { promise, resume };
}

function session(read: () => Promise<BulbState[]>): CyncSession {
  return {
    async command(build, beforeSend) {
      await beforeSend?.();
      build(1, 1);
      return 1;
    },
    readStates: read,
    close: vi.fn(),
  };
}

const deps = (lightSession: CyncSession): RoomLightsDeps =>
  ({ db, room, open: async () => lightSession, now, lockWaitMs: 5_000 });

beforeAll(() => {
  if (!/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Room operation tests require a loopback Firestore emulator.');
  }
  app = initializeApp({ projectId: 'demo-otto' }, 'room-ownership');
  db = getFirestore(app);
});
beforeEach(async () => {
  await Promise.all(['roomLights', 'roomLightOperations', 'alarm', 'alarmTestSessions', 'scheduleV2']
    .map(collection => db.recursiveDelete(db.collection(collection))));
});
afterAll(async () => { if (app) await deleteApp(app); });

it('serializes concurrent commands through close and retains independent side intent and evidence', async () => {
  const readStarted = deferred<void>();
  const leftRead = deferred<BulbState[]>();
  const left = session(() => { readStarted.resume(); return leftRead.promise; });
  const right = session(async () => [RIGHT]);
  const openRight = vi.fn(async () => {
    expect(left.close).toHaveBeenCalledOnce();
    return right;
  });

  const first = setRoomLightsCore(deps(left), { kind: 'color', rgb: LEFT.rgb, brightness: LEFT.brightness, bulb: 'left' });
  await readStarted.promise;
  const competing = setRoomLightsCore({ ...deps(right), open: openRight },
    { kind: 'color', rgb: RIGHT.rgb, brightness: RIGHT.brightness, bulb: 'right' });
  await expect(refreshRoomLightsCore({ ...deps(right), lockWaitMs: 0 })).rejects.toMatchObject({ code: 'resource-exhausted' });
  expect(openRight).not.toHaveBeenCalled();
  leftRead.resume([LEFT]);
  const [leftResult, rightResult] = await Promise.all([first, competing]);
  expect(leftResult.confirmed).toBe(true);
  expect(rightResult).toMatchObject({ confirmed: true, coverage: ['right'], revision: leftResult.revision + 1 });
  expect((await mirror().get()).data()).toMatchObject({
    bulbs: { left: { rgb: LEFT.rgb }, right: { rgb: RIGHT.rgb } },
    observations: { left: { operationId: leftResult.operationId }, right: { operationId: rightResult.operationId } },
    requested: {
      left: { operationId: leftResult.operationId, controllerAcknowledged: true },
      right: { operationId: rightResult.operationId, controllerAcknowledged: true },
    },
  });
});

it('does not let a stale observation publish or release a different owner', async () => {
  const readStarted = deferred<void>();
  const staleRead = deferred<BulbState[]>();
  const physical = session(() => { readStarted.resume(); return staleRead.promise; });
  const stale = refreshRoomLightsCore(deps(physical));
  const staleRejected = expect(stale).rejects.toThrow('no longer current');
  await readStarted.promise;

  // Synthetic administrative override tests fence behavior only. Normal workers cannot steal this lock.
  await lock().set({ owner: 'different-fixture-owner', revision: 300 });
  await mirror().set({ revision: 300, marker: 'newer' });
  staleRead.resume([LEFT, RIGHT]);
  await staleRejected;
  expect(physical.close).toHaveBeenCalledOnce();
  expect((await lock().get()).data()).toMatchObject({ owner: 'different-fixture-owner', revision: 300 });
  expect((await mirror().get()).data()).toEqual({ revision: 300, marker: 'newer' });
});

it('rechecks the authoritative real alarm after opening but before writing a kiosk packet', async () => {
  const opened = deferred<void>();
  const allowOpen = deferred<CyncSession>();
  const send = vi.fn();
  const physical = session(async () => [LEFT, RIGHT]);
  physical.command = async (_build, beforeSend) => {
    await beforeSend?.();
    send();
    return 1;
  };
  const started = setRoomLightsCore({
    ...deps(physical),
    open: () => { opened.resume(); return allowOpen.promise; },
  }, { kind: 'power', on: false });
  const denied = expect(started).rejects.toThrow('wake-up alarm');
  await opened.promise;
  await db.doc('alarm/config').set({ oneOffs: { '2026-11-20': '16:05' } });
  allowOpen.resume(physical);
  await denied;
  expect(send).not.toHaveBeenCalled();
  expect(physical.close).toHaveBeenCalledOnce();
  expect((await lock().get()).data()?.owner).toBeNull();
  const wakeup = await setRoomLightsCore({ ...deps(session(async () => [LEFT, RIGHT])), priority: 'alarm', guard: async () => true },
    { kind: 'power', on: true }, 'alarm');
  expect(wakeup.confirmed).toBe(true);
});

it('gives an active alarm test priority over kiosk/lab writes while allowing guarded test and alarm work', async () => {
  const testId = '9cd54cd6-dc10-4829-851e-29dce31e12b8';
  await db.doc('alarm/test').set({ sessionId: testId });
  await db.doc(`alarmTestSessions/${testId}`).set({ phase: 'restoring' });
  const physical = session(async () => [LEFT, RIGHT]);
  const open = vi.fn(async () => physical);
  await expect(setRoomLightsCore({ ...deps(physical), open }, { kind: 'power', on: true })).rejects.toThrow('alarm test');
  expect(open).not.toHaveBeenCalled();
  await expect(setRoomLightsCore({ ...deps(physical), priority: 'test', guard: async () => true },
    { kind: 'power', on: true }, 'alarm-test')).resolves.toMatchObject({ confirmed: true });
  await expect(setRoomLightsCore({ ...deps(physical), priority: 'alarm', guard: async () => true },
    { kind: 'power', on: true }, 'alarm')).resolves.toMatchObject({ confirmed: true });
});
