import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, RING_LIGHT } from '../../src/lib/alarm';
import { sampleBaseline } from '../../src/lib/scheduleV2/seedData';
import { ServiceError } from '../../src/lib/errors';
import { alarmActionCore, alarmTickCore, setAlarmCore, type AlarmDeps } from '../../src/services/alarm';
import type { RoomLightsResult } from '../../src/services/roomLights';

const cleanup = vi.hoisted(() => vi.fn(async (_deps: AlarmDeps) => false));
vi.mock('../../src/services/alarmTest', () => ({ sweepAbandonedTest: cleanup }));


const PROJECT = 'demo-otto-alarm-ownership';
const RING = Date.parse('2026-11-16T12:00:00Z');
const MIN = 60_000;
let app: App;
let db: Firestore;
const deps = (now: number, effects?: AlarmDeps['lights']): AlarmDeps => ({ now, db, lights: effects });
const confirmed = { confirmed: true } as RoomLightsResult;
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
};
const tap = (action: 'snooze' | 'up', occurrenceId: string, actedAt: number) =>
  ({ operationId: randomUUID(), action, occurrenceId, actedAt });

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Alarm ownership tests require a loopback emulator.');
  }
  app = initializeApp({ projectId: PROJECT }, PROJECT);
  db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  cleanup.mockReset();
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await db.doc('scheduleV2/current').set({ tz: 'America/New_York', baseline: sampleBaseline, oneoffs: [] });
});

it('publishes and dispatches the real alarm before waiting for abandoned test cleanup', async () => {
  const cleanupStarted = deferred();
  const releaseCleanup = deferred();
  const lights = vi.fn<NonNullable<AlarmDeps['lights']>>(async () => confirmed);
  cleanup.mockImplementationOnce(async () => {
    cleanupStarted.resolve();
    await releaseCleanup.promise;
    return false;
  });

  const tick = alarmTickCore(deps(RING, lights));
  await cleanupStarted.promise;
  try {
    expect((await db.doc('alarm/current').get()).get('phase')).toBe('ringing');
    expect(lights).toHaveBeenCalledExactlyOnceWith(RING_LIGHT, expect.objectContaining({ priority: 'alarm' }));
  } finally {
    releaseCleanup.resolve();
    await tick;
  }
});

it('claims one step across concurrent ticks and rejects an older sunrise step', async () => {
  const lights = vi.fn<NonNullable<AlarmDeps['lights']>>(async (_input, context) => {
    expect(await db.runTransaction(context.guard)).toBe(true);
    return confirmed;
  });
  await Promise.all(Array.from({ length: 5 }, () => alarmTickCore(deps(RING - 8 * MIN, lights))));
  await alarmTickCore(deps(RING - 9 * MIN, lights));
  expect(lights).toHaveBeenCalledOnce();
  expect((await db.doc('alarm/state').get()).get('lastStep')).toBe('sunrise-2');
});

it.each(['up', 'snooze'] as const)('a delayed ring cannot command or overwrite a concurrent %s action', async action => {
  const started = deferred();
  const finish = deferred();
  const physical = vi.fn();
  const first = alarmTickCore(deps(RING, async (input, ownership) => {
    started.resolve();
    await finish.promise;
    if (await db.runTransaction(ownership.guard)) physical(input);
    return confirmed;
  }));
  await started.promise;
  const pinned = (await db.doc('alarm/current').get()).get('plan.occurrenceId') as string;
  try {
    await alarmActionCore(deps(RING + 1_000), tap(action, pinned, RING + 1_000));
  } finally {
    finish.resolve();
    await first;
  }
  expect(physical).not.toHaveBeenCalled();
  const current = (await db.doc('alarm/current').get()).data();
  expect(current).toMatchObject(action === 'up'
    ? { phase: 'done', up: true } : { phase: 'snoozed', snoozeUntil: RING + 1_000 + 9 * MIN });
});

it('commits a snooze once using the original tap time and prevents conflicting UUID reuse', async () => {
  const view = await alarmTickCore(deps(RING));
  const action = tap('snooze', view.plan!.occurrenceId, RING + MIN);
  await Promise.all(Array.from({ length: 4 }, () => alarmActionCore(deps(RING + 2 * MIN), action)));
  const state = (await db.doc('alarm/state').get()).data();
  expect(state).toMatchObject({ snoozeUntil: RING + 10 * MIN, snoozes: 1 });
  const replay = await alarmActionCore(deps(RING + 4 * MIN), action);
  expect(replay).toMatchObject({ snoozeUntil: RING + 10 * MIN, actionApplied: true });
  expect((await db.doc('alarm/current').get()).get('actionApplied')).toBeUndefined();
  expect((await db.collection('alarmOperations').get()).size).toBe(1);
  await expect(alarmActionCore(deps(RING + 4 * MIN), { ...action, action: 'up' }))
    .rejects.toMatchObject({ code: 'failed-precondition' });
});

it('makes an expired offline snooze a no-op and rejects taps after a same-day replan', async () => {
  const initial = await alarmTickCore(deps(RING));
  const original = initial.plan!.occurrenceId;
  const expired = tap('snooze', original, RING + MIN);
  await expect(alarmActionCore(deps(RING + 11 * MIN), expired))
    .resolves.toMatchObject({ phase: 'ringing', snoozeUntil: null, actionApplied: false });
  await expect(alarmActionCore(deps(RING + 12 * MIN), expired)).resolves.toMatchObject({ actionApplied: false });
  const changed = await setAlarmCore(deps(RING + 11 * MIN), { schoolTime: '07:10' });
  expect(changed.plan?.occurrenceId).not.toBe(original);
  await expect(alarmActionCore(deps(RING + 11 * MIN), tap('up', original, RING + 2 * MIN)))
    .rejects.toMatchObject({ code: 'failed-precondition' });
  expect((await db.doc('alarm/current').get()).data()).toMatchObject({ phase: 'ringing', up: false });
});

it("accepts a tap from a kiosk clock that runs behind; after I'M UP only a one-off for this morning rings", async () => {
  const lights = vi.fn<NonNullable<AlarmDeps['lights']>>(async () => confirmed);
  const initial = await alarmTickCore(deps(RING, lights));
  // The kiosk's clock is 2 minutes behind: its I'M UP looks like it came before the sunrise.
  await expect(alarmActionCore(deps(RING + MIN, lights), tap('up', initial.plan!.occurrenceId, RING - 12 * MIN)))
    .resolves.toMatchObject({ phase: 'done', up: true, actionApplied: true });
  // Moved underneath (not through setAlarm): still done, no second ring.
  await db.doc('alarm/config').set({ ...DEFAULT_CONFIG, schoolTime: '07:03' });
  lights.mockClear();
  await expect(alarmTickCore(deps(RING + 4 * MIN, lights))).resolves.toMatchObject({ phase: 'done', up: true });
  expect(lights).not.toHaveBeenCalled();
  // A standing change shapes tomorrow; today stays done.
  await expect(setAlarmCore(deps(RING + 5 * MIN), { schoolTime: '07:06' })).resolves.toMatchObject({ up: true });
  // A one-off for this morning, still ahead: a fresh occurrence that rings.
  const changed = await setAlarmCore(deps(RING + 5 * MIN), { oneOff: { date: '2026-11-16', time: '07:07' } });
  expect(changed).toMatchObject({ up: false });
  await expect(alarmTickCore(deps(RING + 7 * MIN, lights))).resolves.toMatchObject({ phase: 'ringing' });
  expect(lights).toHaveBeenCalledWith(RING_LIGHT, expect.any(Object));
});

it('never projects an older configuration read and safely retries a pre-command room busy result', async () => {
  await db.doc('alarm/config').set(DEFAULT_CONFIG);
  const lights = vi.fn<NonNullable<AlarmDeps['lights']>>(async () => confirmed);
  lights.mockRejectedValueOnce(new ServiceError('resource-exhausted', 'Room busy before command'));
  await alarmTickCore(deps(RING, lights));
  await alarmTickCore(deps(RING + 10_000, lights));
  expect(lights).toHaveBeenCalledTimes(2);
  expect(lights).toHaveBeenLastCalledWith(RING_LIGHT, expect.any(Object));

  await Promise.all([
    setAlarmCore(deps(RING + 2 * MIN), { volume: 30 }),
    setAlarmCore(deps(RING + MIN), { wakeTrack: 'fixture-song' }),
  ]);
  expect((await db.doc('alarm/current').get()).get('config')).toMatchObject({ volume: 30, wakeTrack: 'fixture-song' });
});
