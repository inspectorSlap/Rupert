import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { awardTokensCore, markDoneCore, setChoiceCore, setHoldCore, skipBlockCore } from '../../src/services/dayState';
import { setDayStateAdminCore } from '../../src/services/adminSchedule';
import { ServiceError } from '../../src/lib/errors';
import { sampleBaseline } from '../../src/lib/scheduleV2/seedData';
import { sampleFixtures } from '../_fixtures';
import type { DayStateDoc } from '../../src/lib/types';

// Emulator integration for the Schedule v2 runtime-HIL write path (markDone / setChoice).
// FIRESTORE_EMULATOR_HOST is set by `firebase emulators:exec` (npm run test:integration).

const PROJECT = 'demo-otto';
const TUE = '2026-09-22'; // a school weekday (getDay === 2)

let app: App;
let db: Firestore;

async function clearFirestore(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
  await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
}

async function seedScheduleV2(): Promise<void> {
  await db.collection('scheduleV2').doc('current').set({
    tz: 'America/New_York',
    baseline: sampleBaseline,
    fixtures: sampleFixtures,
    occurrences: [],
    oneoffs: [],
  });
}

const getDay = async (date: string): Promise<DayStateDoc | undefined> =>
  (await db.collection('dayState').doc(date).get()).data() as DayStateDoc | undefined;

beforeAll(() => {
  app = initializeApp({ projectId: PROJECT }, 'itest-dayState');
  db = getFirestore(app);
});
afterAll(async () => {
  await deleteApp(app);
});
beforeEach(async () => {
  await clearFirestore();
  await seedScheduleV2();
});

describe('markDoneCore', () => {
  it('marks a self-markable block done and persists it', async () => {
    const res = await markDoneCore(db, { date: TUE, blockId: 'shower', done: true });
    expect(res.done).toEqual(['shower']);
    expect((await getDay(TUE))?.done).toEqual(['shower']);
  });

  it('resolves a one-off block an older caller names by its raw ID, and refuses an ambiguous one', async () => {
    const insert = (id: string) => ({ id, date: TUE, label: 'Errand', ops: [{ op: 'insert', block: {
      id: 'errand', label: 'Errand', kind: 'rec', tag: 'errand', duration: 20, move: 'bumpable', place: { prefer: '16:00' },
    } }] });
    await db.doc('scheduleV2/current').update({ oneoffs: [insert('first')] });
    expect((await markDoneCore(db, { date: TUE, blockId: 'errand', done: true })).done).toEqual(['first:errand']);
    await db.doc('scheduleV2/current').update({ oneoffs: [insert('first'), insert('second')] });
    await expect(skipBlockCore(db, { date: TUE, blockId: 'errand', skip: true })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('undoing clears done', async () => {
    await markDoneCore(db, { date: TUE, blockId: 'shower', done: true });
    const res = await markDoneCore(db, { date: TUE, blockId: 'shower', done: false });
    expect(res.done).toEqual([]);
  });

  it('is idempotent — marking twice keeps one entry', async () => {
    await markDoneCore(db, { date: TUE, blockId: 'shower', done: true });
    const res = await markDoneCore(db, { date: TUE, blockId: 'shower', done: true });
    expect(res.done).toEqual(['shower']);
  });

  it('marks the homework confirm-lock done (the "YES — done" path records it)', async () => {
    const res = await markDoneCore(db, { date: TUE, blockId: 'hw', done: true });
    expect(res.done).toEqual(['hw']);
  });

  it('marks the get-ready checklist block done (completion records to dayState)', async () => {
    const res = await markDoneCore(db, { date: TUE, blockId: 'getready', done: true });
    expect(res.done).toEqual(['getready']);
  });

  it('rejects a wall (school) — a real-world event, not a block to swipe', async () => {
    await expect(markDoneCore(db, { date: TUE, blockId: 'school', done: true })).rejects.toBeInstanceOf(ServiceError);
  });

  it('rejects an unknown block', async () => {
    await expect(markDoneCore(db, { date: TUE, blockId: 'nope', done: true })).rejects.toBeInstanceOf(ServiceError);
  });

  it('rejects a malformed date', async () => {
    await expect(markDoneCore(db, { date: '9/22/26', blockId: 'shower', done: true })).rejects.toBeInstanceOf(ServiceError);
  });
});

describe('skipBlockCore', () => {
  it('skips a soft block and persists it, distinct from done', async () => {
    const res = await skipBlockCore(db, { date: TUE, blockId: 'hw', skip: true });
    expect(res.skipped).toEqual(['hw']);
    expect(res.done).toEqual([]);
    expect((await getDay(TUE))?.skipped).toEqual(['hw']);
  });

  it('undoes a skip', async () => {
    await skipBlockCore(db, { date: TUE, blockId: 'hw', skip: true });
    const res = await skipBlockCore(db, { date: TUE, blockId: 'hw', skip: false });
    expect(res.skipped).toEqual([]);
  });

  it('rejects skipping a wall (school)', async () => {
    await expect(skipBlockCore(db, { date: TUE, blockId: 'school', skip: true })).rejects.toBeInstanceOf(ServiceError);
  });
});

describe('setHoldCore', () => {
  it('sets and clears the global hold flag', async () => {
    expect((await setHoldCore(db, { date: TUE, held: true })).held).toBe(true);
    expect((await getDay(TUE))?.held).toBe(true);
    expect((await setHoldCore(db, { date: TUE, held: false })).held).toBe(false);
  });

  it('remembers the held task and clears it on resume', async () => {
    const paused = await setHoldCore(db, { date: TUE, held: true, blockId: 'dinner' });
    expect([paused.held, paused.heldBlockId]).toEqual([true, 'dinner']);
    expect((await getDay(TUE))?.heldBlockId).toBe('dinner');
    const resumed = await setHoldCore(db, { date: TUE, held: false });
    expect([resumed.held, resumed.heldBlockId]).toEqual([false, null]);
  });
});

describe('awardTokensCore', () => {
  it('increments and deducts the token balance', async () => {
    expect((await awardTokensCore(db, { date: TUE, amount: 3, reason: 'goal-on-time' })).tokens).toBe(3);
    expect((await awardTokensCore(db, { date: TUE, amount: 2 })).tokens).toBe(5);
    expect((await awardTokensCore(db, { date: TUE, amount: -1 })).tokens).toBe(4);
  });

  it('rejects a non-finite amount', async () => {
    await expect(awardTokensCore(db, { date: TUE, amount: Number.NaN })).rejects.toBeInstanceOf(ServiceError);
  });
});

describe('setChoiceCore', () => {
  it('sets a valid ambiguity flip', async () => {
    const res = await setChoiceCore(db, { date: TUE, key: 'soccer-practice~dinner', value: 'before' });
    expect(res.choices).toEqual({ 'soccer-practice~dinner': 'before' });
    expect((await getDay(TUE))?.choices).toEqual({ 'soccer-practice~dinner': 'before' });
  });

  it('clearing (null) removes the key', async () => {
    await setChoiceCore(db, { date: TUE, key: 'soccer-practice~dinner', value: 'after' });
    const res = await setChoiceCore(db, { date: TUE, key: 'soccer-practice~dinner', value: null });
    expect(res.choices).toEqual({});
  });

  it('rejects a key that is not a flippable ordering', async () => {
    await expect(setChoiceCore(db, { date: TUE, key: 'soccer-game~dinner', value: 'before' })).rejects.toBeInstanceOf(ServiceError);
  });

  it('markDone and setChoice share one doc', async () => {
    await markDoneCore(db, { date: TUE, blockId: 'shower', done: true });
    await setChoiceCore(db, { date: TUE, key: 'soccer-practice~dinner', value: 'before' });
    const doc = await getDay(TUE);
    expect(doc?.done).toEqual(['shower']);
    expect(doc?.choices).toEqual({ 'soccer-practice~dinner': 'before' });
  });
});

describe('mutually exclusive outcomes', () => {
  const done = (enabled: boolean) => markDoneCore(db, { date: TUE, blockId: 'shower', done: enabled });
  const skip = (enabled: boolean) => skipBlockCore(db, { date: TUE, blockId: 'shower', skip: enabled });

  it('switches in both directions and undo never restores an earlier outcome', async () => {
    await done(true);
    expect(await skip(true)).toMatchObject({ done: [], skipped: ['shower'] });
    expect(await done(false)).toMatchObject({ done: [], skipped: ['shower'] });
    expect(await done(true)).toMatchObject({ done: ['shower'], skipped: [] });
    expect(await skip(false)).toMatchObject({ done: ['shower'], skipped: [] });
    expect(await done(false)).toMatchObject({ done: [], skipped: [] });
  });

  it('repairs a legacy conflict when undoing a skip without recovering an unsupported completion', async () => {
    await db.doc(`dayState/${TUE}`).set({ done: ['shower', 'hw'], skipped: ['shower', 'hw'] });
    expect(await skip(false)).toMatchObject({ done: [], skipped: ['hw'] });
    expect(await getDay(TUE)).toMatchObject({ done: [], skipped: ['hw'] });
  });

  it('serializes concurrent opposite taps without dropping unrelated state', async () => {
    await setHoldCore(db, { date: TUE, held: true, blockId: 'dinner' });
    await Promise.all([done(true), skip(true), done(true), skip(true)]);
    const state = await getDay(TUE);
    expect((state?.done ?? []).concat(state?.skipped ?? [])).toEqual(['shower']);
    expect(state).toMatchObject({ held: true, heldBlockId: 'dinner' });
  });

  it('admin completion replaces the chosen skip and rejects current hard walls', async () => {
    await skip(true);
    await setDayStateAdminCore(db, { date: TUE, done: ['shower'] });
    expect(await getDay(TUE)).toMatchObject({ done: ['shower'], skipped: [] });
    await expect(setDayStateAdminCore(db, { date: TUE, done: ['school'] }))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    expect(await getDay(TUE)).toMatchObject({ done: ['shower'], skipped: [] });
  });
});
