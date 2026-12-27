import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { sampleBaseline } from '../../src/lib/scheduleV2/seedData';
import { TONE_RGB, type BulbState } from '../../src/lib/cync/protocol';
import type { CyncRoom, CyncSession } from '../../src/lib/cync/session';
import { alarmTestCore, sweepAbandonedTest, TEST_ABANDON_MS } from '../../src/services/alarmTest';
import { TEST_RESTORE_LIMIT_MS } from '../../src/services/alarmContext';
import type { AlarmDeps } from '../../src/services/alarm';
import { planRoomLights, setRoomLightsCore, refreshRoomLightsCore, type RoomLightsInput, type RoomLightsState } from '../../src/services/roomLights';
const projectId = 'demo-otto-alarm-test-ownership';
const noon = Date.parse('2026-11-14T17:00:00Z');
const monday = Date.parse('2026-11-16T12:00:00Z');
const room: CyncRoom = { homeId: 1, groupId: 32770, name: 'Fixture', controllers: [100],
  bulbs: [{ name: 'Left', meshIndex: 5, side: 'left' }, { name: 'Right', meshIndex: 6, side: 'right' }] };
const left: RoomLightsState = { on: true, brightness: 60, mode: 'color', rgb: [140, 0, 255], temp: 30 };
const right: RoomLightsState = { on: false, brightness: 50, mode: 'white', rgb: [255, 255, 255], temp: 10 };
let app: App;
let db: Firestore;
beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Local emulator required');
  app = initializeApp({ projectId }, 'alarm-test-ownership'); db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  await db.doc('scheduleV2/current').set({ tz: 'America/New_York', baseline: sampleBaseline, oneoffs: [] });
});
function fixture(single = false) {
  const selectedRoom = single ? { ...room, bulbs: room.bulbs.filter(bulb => bulb.side === 'left') } : room;
  let now = noon;
  const physical = { left: structuredClone(left), right: structuredClone(right) };
  const effects: RoomLightsInput[] = [];
  let hold: (() => Promise<void>) | undefined;
  let fail = false;
  let partial = false;
  const report = (): BulbState[] => selectedRoom.bulbs.filter(b => !partial || b.side === 'right').map(b => {
    const state = physical[b.side!];
    return { meshIndex: b.meshIndex, on: state.on, brightness: state.on ? state.brightness : 0,
      tone: state.mode === 'color' ? TONE_RGB : state.temp, rgb: state.rgb };
  });
  const open = (input?: RoomLightsInput): Promise<CyncSession> => Promise.resolve({
    async command(build, beforeSend) {
      await beforeSend?.(); build(100, 1);
      if (fail) throw new Error('fixture light failure');
      if (input) {
        for (const side of ['left', 'right'] as const) {
          if (!input.bulb || input.bulb === side) physical[side] = planRoomLights(input, physical[side]).expected;
        }
        effects.push(input);
      }
      if (hold) { const pending = hold; hold = undefined; await pending(); }
      return 100;
    },
    async readStates() { return report(); }, close() {},
  });
  const deps: AlarmDeps = {
    db, now, clock: () => now, sleep: async ms => { now += ms; },
    lights: (input, ownership) => setRoomLightsCore({ db, room: selectedRoom, open: () => open(input), now: () => now,
      guard: ownership.guard, priority: ownership.priority, lockWaitMs: 4000 }, input),
    refreshLights: ownership => refreshRoomLightsCore({ db, room: selectedRoom, open: () => open(), now: () => now,
      guard: ownership.guard, priority: ownership.priority }),
  };
  return { deps, physical, effects, setHold(value: () => Promise<void>) { hold = value; },
    setFail(value: boolean) { fail = value; }, setPartial(value: boolean) { partial = value; },
    setNow(value: number) { now = value; deps.now = value; } };
}
const read = async (id: string) => (await db.doc(`alarmTestSessions/${id}`).get()).data()!;

it('runs once per session, preserves original snapshot, restores each side with observed evidence', async () => {
  const f = fixture(); const sessionId = randomUUID();
  expect(await alarmTestCore(f.deps, { action: 'start', sessionId })).toMatchObject({ phase: 'running', ringAt: noon + 30000 });
  const count = f.effects.length;
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  expect(f.effects).toHaveLength(count);
  expect((await read(sessionId)).prev.bulbs.left.rgb).toEqual(left.rgb);
  expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ phase: 'restored', restored: true });
  expect(f.physical.left).toMatchObject({ on: left.on, mode: left.mode, rgb: left.rgb, brightness: left.brightness }); expect(f.physical.right.on).toBe(false);
  expect((await db.doc('alarm/test').get()).exists).toBe(false);
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  expect((await read(sessionId)).phase).toBe('restored');
});

it('cancellation waits for an in-flight physical effect, then restoration is final', async () => {
  const f = fixture(); const sessionId = randomUUID();
  let release!: () => void; let entered!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.setHold(async () => { entered(); await paused; });
  const start = alarmTestCore(f.deps, { action: 'start', sessionId });
  await started;
  const end = alarmTestCore(f.deps, { action: 'end', sessionId });
  for (let i = 0; i < 100 && (await read(sessionId)).phase !== 'restoring'; i++) { /* real transaction barrier */ }
  expect((await read(sessionId)).phase).toBe('restoring');
  release();
  await start;
  expect(await end).toMatchObject({ phase: 'restored' });
  expect(f.physical.left).toMatchObject({ on: left.on, mode: left.mode, rgb: left.rgb, brightness: left.brightness }); expect(f.physical.right.on).toBe(false);
  expect(f.effects.filter(input => !input.bulb)).toHaveLength(1);
});

it('end-before-start tombstones an ID without cancelling a newer session', async () => {
  const f = fixture(); const cancelled = randomUUID(); const current = randomUUID();
  await alarmTestCore(f.deps, { action: 'end', sessionId: cancelled });
  expect(await alarmTestCore(f.deps, { action: 'start', sessionId: cancelled })).toMatchObject({ phase: 'cancelled' });
  expect(f.effects).toHaveLength(0);
  await alarmTestCore(f.deps, { action: 'start', sessionId: current });
  await alarmTestCore(f.deps, { action: 'end', sessionId: cancelled });
  expect((await read(current)).phase).toBe('running');
  expect((await db.doc('alarm/test').get()).data()?.sessionId).toBe(current);
});

it('failed restoration retains its original snapshot and sweep can resume it', async () => {
  const f = fixture(); const sessionId = randomUUID();
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  f.setFail(true);
  expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ phase: 'restoring', restored: false });
  expect((await read(sessionId)).prev.bulbs.left.rgb).toEqual(left.rgb);
  f.setFail(false); f.setNow(noon + 90000);
  expect(await sweepAbandonedTest(f.deps)).toBe(true);
  expect((await read(sessionId)).phase).toBe('restored');
});

it('partial reports never authorize a test snapshot or discard restoration', async () => {
  const f = fixture(); const blocked = randomUUID();
  f.setPartial(true);
  expect(await alarmTestCore(f.deps, { action: 'start', sessionId: blocked })).toMatchObject({ phase: 'cancelled' });
  expect(f.effects).toHaveLength(0);
  f.setPartial(false); const sessionId = randomUUID();
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  f.setPartial(true);
  expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ phase: 'restoring' });
  expect((await read(sessionId)).restoreIndex).toBe(0);
  f.setPartial(false); expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ restored: true });
});

it('a real alarm blocks start/restore, and a restore it interrupted is abandoned, never replayed over it', async () => {
  const f = fixture(); const sessionId = randomUUID();
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  const count = f.effects.length; f.setNow(monday);
  await expect(alarmTestCore(f.deps, { action: 'start', sessionId: randomUUID() })).rejects.toThrow();
  expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ phase: 'restoring' });
  expect(f.effects).toHaveLength(count);
  f.setNow(monday + 60_000);
  expect(await sweepAbandonedTest(f.deps)).toBe(true);
  expect(await read(sessionId)).toMatchObject({ phase: 'abandoned', abandonedReason: expect.stringContaining('real alarm') });
  f.setNow(monday + 60 * 60000);
  await sweepAbandonedTest(f.deps);
  expect(f.effects).toHaveLength(count); // the pre-test look is never put back over the alarm's
  expect((await db.doc('alarm/test').get()).exists).toBe(false);
  const next = randomUUID(); await alarmTestCore(f.deps, { action: 'start', sessionId: next });
  f.setNow(f.deps.now + TEST_ABANDON_MS + 1);
  expect(await sweepAbandonedTest(f.deps)).toBe(true);
  expect((await read(next)).phase).toBe('restored');
});

it('restores a fully observed single bulb by side, never widening the snapshot to a group', async () => {
  const f = fixture(true); const sessionId = randomUUID();
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  const before = f.effects.length;
  expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ restored: true });
  expect(f.effects.slice(before)).toEqual([{ kind: 'color', rgb: left.rgb, brightness: 60, bulb: 'left' }]);
});

it('real-alarm preemption during capture cancels an effect-free test immediately', async () => {
  const f = fixture(); const sessionId = randomUUID();
  const refresh = f.deps.refreshLights!;
  f.deps.refreshLights = async ownership => {
    const seen = await refresh(ownership);
    f.setNow(monday);
    return seen;
  };
  expect(await alarmTestCore(f.deps, { action: 'start', sessionId })).toMatchObject({ phase: 'cancelled' });
  expect(f.effects).toHaveLength(0);
  expect((await db.doc('alarm/test').get()).exists).toBe(false);
});

it('a restore stuck past its limit stops holding the room and is abandoned', async () => {
  const f = fixture(); const sessionId = randomUUID();
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  f.setFail(true);
  expect(await alarmTestCore(f.deps, { action: 'end', sessionId })).toMatchObject({ phase: 'restoring' });
  // Kiosk and lab writes wait for the restore while it is fresh…
  await expect(setRoomLightsCore({ db, room, open: async () => { throw new Error('unused'); }, now: () => noon + 60_000 },
    { kind: 'power', on: true })).rejects.toThrow('alarm test');
  // …and not once it is stuck past the limit, even before the sweep runs.
  const later = noon + TEST_RESTORE_LIMIT_MS + 60_000;
  await expect(setRoomLightsCore({ db, room, open: async () => { throw new Error('GE unreachable'); }, now: () => later },
    { kind: 'power', on: true })).rejects.toThrow('GE unreachable');
  f.setNow(later);
  expect(await sweepAbandonedTest(f.deps)).toBe(true);
  expect(await read(sessionId)).toMatchObject({ phase: 'abandoned' });
  expect((await db.doc('alarm/test').get()).exists).toBe(false);
  expect((await db.collection('agentFailures').where('failureType', '==', 'alarm-test-abandoned').get()).size).toBe(1);
});

it('publishes the running test on alarm/test so the kiosk can play its sunrise before the start call returns', async () => {
  const f = fixture(); const sessionId = randomUUID();
  let pointer: FirebaseFirestore.DocumentData | undefined;
  const lights = f.deps.lights!;
  f.deps.lights = async (input, ownership) => {
    pointer ??= (await db.doc('alarm/test').get()).data();
    return lights(input, ownership);
  };
  await alarmTestCore(f.deps, { action: 'start', sessionId });
  expect(pointer).toEqual({ sessionId, phase: 'running', ringAt: noon + 30_000 });
});
