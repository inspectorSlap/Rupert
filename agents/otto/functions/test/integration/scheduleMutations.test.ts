import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { sampleBaseline } from '../../src/lib/scheduleV2/seedData';
import type { Fixture, OneOff } from '../../src/lib/scheduleV2/types';
import { scheduleMakeupCore } from '../../src/services/makeup';
import { pruneStaleScheduleCore } from '../../src/services/pruneSchedule';
import { readScheduleSource, writeScheduleSource } from '../../src/services/scheduleSource';

const project = 'demo-otto';
const date = '2026-11-10';
const fixture = (id: string, at: string): Fixture => ({
  id, label: id, kind: 'sport', tag: 'karate', duration: 60,
  recur: { days: [2] }, at: '17:00', makeup: { day: 6, at },
});
const oneOff = (id: string, on: string): OneOff => ({ id, date: on, label: id, kind: 'note', ops: [] });
let app: App;
let db: Firestore;

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Local emulator required');
  app = initializeApp({ projectId: project }, project);
  db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  await db.doc('scheduleV2/current').set({
    revision: 7, tz: 'America/New_York', baseline: sampleBaseline,
    fixtures: [fixture('karate-a', '12:00'), fixture('karate-b', '14:00')], occurrences: [], oneoffs: [],
  });
});
const read = () => db.doc('scheduleV2/current').get();

it('preserves simultaneous independent makeups and makes identical retries a revision no-op', async () => {
  const send = (fixtureId: string) => scheduleMakeupCore(db, { fixtureId, date });
  const applied = await Promise.all([send('karate-a'), send('karate-b'), send('karate-a')]);
  expect(applied[0]).toEqual({ fixtureId: 'karate-a', makeupDate: '2026-11-14', at: '12:00' });
  expect(applied[2]).toEqual(applied[0]);
  const actual = await read();
  expect(actual.get('occurrences')).toHaveLength(2);
  expect(actual.get('occurrences')).toEqual(expect.arrayContaining([
    { fixtureId: 'karate-a', date: '2026-11-14', at: '12:00' },
    { fixtureId: 'karate-b', date: '2026-11-14', at: '14:00' },
  ]));
  expect(actual.get('revision')).toBe(9);
});

it('reschedules a canceled makeup even when its date and time match', async () => {
  const occurrence = { fixtureId: 'karate-a', date: '2026-11-14', at: '12:00' };
  await db.doc('scheduleV2/current').update({ occurrences: [{ ...occurrence, skip: true }] });

  await scheduleMakeupCore(db, { fixtureId: occurrence.fixtureId, date });
  const actual = await read();
  expect(actual.get('occurrences')).toEqual([occurrence]);
  expect(actual.get('revision')).toBe(8);

  await scheduleMakeupCore(db, { fixtureId: occurrence.fixtureId, date });
  expect((await read()).get('revision')).toBe(8);
});

it('rejects makeup for missing or non-makeup fixtures without spending a revision', async () => {
  await expect(scheduleMakeupCore(db, { fixtureId: 'missing', date })).rejects.toMatchObject({ code: 'not-found' });
  await db.runTransaction(async tx => {
    const current = await readScheduleSource(tx, db);
    const { makeup: _unused, ...without } = current.source.fixtures[0];
    writeScheduleSource(tx, db, current, { fixtures: [without, current.source.fixtures[1]] });
  });
  await expect(scheduleMakeupCore(db, { fixtureId: 'karate-a', date })).rejects.toMatchObject({ code: 'failed-precondition' });
  expect((await read()).get('revision')).toBe(8);
});

it('prunes while preserving a concurrent editor write and makeup to different tiers', async () => {
  await db.doc('scheduleV2/current').update({
    oneoffs: [oneOff('expired', '2026-11-07')],
    occurrences: [{ fixtureId: 'karate-b', date: '2026-11-07', at: '14:00' }],
  });
  const future = oneOff('new-future', '2026-11-19');
  const edit = db.runTransaction(async tx => {
    const current = await readScheduleSource(tx, db);
    return writeScheduleSource(tx, db, current, { oneoffs: [...current.source.oneoffs, future] });
  });
  const now = new Date('2026-11-12T17:00:00Z');
  await Promise.all([edit, pruneStaleScheduleCore(db, now), scheduleMakeupCore(db, { fixtureId: 'karate-a', date })]);
  const current = await read();
  expect(current.get('oneoffs')).toEqual([future]);
  expect(current.get('occurrences')).toEqual([{ fixtureId: 'karate-a', date: '2026-11-14', at: '12:00' }]);
  expect(current.get('revision')).toBe(10);
  expect(await pruneStaleScheduleCore(db, now)).toMatchObject({ changed: false });
  expect((await read()).get('revision')).toBe(10);
});
