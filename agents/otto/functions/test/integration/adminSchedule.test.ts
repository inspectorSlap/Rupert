import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  getScheduleCore,
  setScheduleCore,
  previewDayCore,
  sendNudgeCore,
  setDayStateAdminCore,
} from '../../src/services/adminSchedule';
import { ADMIN_OPS } from '../../src/admin/ops';
import { ServiceError } from '../../src/lib/errors';
import { sampleBaseline } from '../../src/lib/scheduleV2/seedData';
import { sampleFixtures } from '../_fixtures';

// Emulator integration for the Rupert admin API cores (schedule v2 / dayState / nudges).

const PROJECT = 'demo-otto';
const WED = '2026-09-23';

let app: App;
let db: Firestore;

async function clearFirestore(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
}

beforeAll(() => {
  if (!/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Schedule admin integration tests require a loopback Firestore emulator.');
  }
  app = initializeApp({ projectId: PROJECT }, 'itest-adminSchedule');
  db = getFirestore(app);
});
afterAll(async () => {
  if (app) await deleteApp(app);
});
beforeEach(async () => {
  await clearFirestore();
  await db.collection('scheduleV2').doc('current').set({ tz: 'America/New_York', baseline: sampleBaseline, fixtures: sampleFixtures, occurrences: [], oneoffs: [] });
});

describe('adminSchedule cores', () => {
  it('get returns the full v2 source', async () => {
    const s = await getScheduleCore(db);
    expect(s.baseline).toBeTruthy();
    expect(s.revision).toBe(0);
    expect(s.fixtures.length).toBe(1); // soccer-practice (games come from the calendar now)
    expect(s.occurrences).toEqual([]);
  });

  it('set replaces only the tiers provided and advances the revision', async () => {
    const r = await setScheduleCore(db, { expectedRevision: 0, occurrences: [{ fixtureId: 'soccer-practice', date: '2026-09-22', at: '17:00' }] });
    expect(r).toEqual({ wrote: ['occurrences'], revision: 1 });
    const s = await getScheduleCore(db);
    expect(s.occurrences).toHaveLength(1);
    expect(s.fixtures.length).toBe(1); // untouched
  });

  it('removing a fixture alone cascades to its occurrences and the one-offs aimed at it', async () => {
    await setScheduleCore(db, {
      expectedRevision: 0,
      occurrences: [{ fixtureId: 'soccer-practice', date: '2026-09-22', at: '17:00' }],
      oneoffs: [{ id: 'no-practice', date: '2026-09-29', label: 'No practice', ops: [{ op: 'cancel', target: { id: 'soccer-practice' } }] }],
    });
    const r = await setScheduleCore(db, { expectedRevision: 1, fixtures: [] });
    expect(r.revision).toBe(2);
    const s = await getScheduleCore(db);
    expect(s).toMatchObject({ fixtures: [], occurrences: [], oneoffs: [] });
  });

  it('set with nothing to write throws', async () => {
    await expect(setScheduleCore(db, { expectedRevision: 0 })).rejects.toBeInstanceOf(ServiceError);
  });

  it('rejects malformed nested values, unknown fields and stale replacements without altering the source', async () => {
    const ref = db.doc('scheduleV2/current');
    const before = (await ref.get()).data();
    for (const body of [
      { oneoffs: [] },
      { expectedRevision: 0, unexpected: true, oneoffs: [] },
      { expectedRevision: 0, tz: 'Not/A_Timezone' },
      { expectedRevision: 0, occurrences: [{ fixtureId: 'soccer-practice', date: '2026-02-30', at: '17:00' }] },
      { expectedRevision: 0, oneoffs: [{ id: 'fixture', date: WED, label: 'Fixture', ops: [{ op: 'cancel', target: { id: 'missing' } }] }] },
      { expectedRevision: 0, fixtures: [{ ...sampleFixtures[0], recur: { days: [7] } }] },
    ]) {
      expect((await ADMIN_OPS.setSchedule(db, body)).status, JSON.stringify(body)).toBe(400);
      expect((await ref.get()).data()).toEqual(before);
    }
    const updated = await ADMIN_OPS.setSchedule(db, { expectedRevision: 0, occurrences: [{ fixtureId: 'soccer-practice', date: WED }] });
    expect(updated).toMatchObject({ status: 200, body: { revision: 1 } });
    expect(await ADMIN_OPS.setSchedule(db, { expectedRevision: 0, occurrences: [] }))
      .toMatchObject({ status: 409, body: { ok: false, code: 'aborted' } });
    expect((await getScheduleCore(db)).occurrences).toHaveLength(1);
    // Removing the fixture alone is an ordinary edit: its occurrence goes with it.
    expect(await ADMIN_OPS.setSchedule(db, { expectedRevision: 1, fixtures: [] }))
      .toMatchObject({ status: 200, body: { revision: 2 } });
    expect((await getScheduleCore(db)).occurrences).toHaveLength(0);
  });

  it('commits exactly one simultaneous write from the same legacy revision', async () => {
    const oneoffs = [{ id: 'holiday', date: WED, label: 'Holiday', ops: [{ op: 'setFrame', frame: 'open' }] }];
    const occurrences = [{ fixtureId: 'soccer-practice', date: WED, at: '17:00' }];
    const concurrent = await Promise.all([
      ADMIN_OPS.setSchedule(db, { expectedRevision: 0, oneoffs }),
      ADMIN_OPS.setSchedule(db, { expectedRevision: 0, occurrences }),
    ]);
    expect(concurrent.map(r => r.status).sort()).toEqual([200, 409]);
    const first = await getScheduleCore(db);
    expect(first.revision).toBe(1);
    expect(first.oneoffs.length + first.occurrences.length).toBe(1);
    const retry = await ADMIN_OPS.setSchedule(db, {
      expectedRevision: first.revision,
      ...(first.oneoffs.length ? { occurrences } : { oneoffs }),
    });
    expect(retry).toMatchObject({ status: 200, body: { revision: 2 } });
    expect(await getScheduleCore(db)).toMatchObject({ oneoffs, occurrences, revision: 2 });
  });

  it('replaces nested tiers without retaining removed fields and initializes a valid empty source', async () => {
    const ref = db.doc('scheduleV2/current');
    await ref.update({ 'baseline.tokenPolicy': { bedtimeMinutesPerToken: 5, bedtimeMaxBonus: 10 }, customServerField: 'keep' });
    await setScheduleCore(db, { expectedRevision: 0, baseline: sampleBaseline });
    expect((await ref.get()).data()).toMatchObject({ customServerField: 'keep', revision: 1 });
    expect((await ref.get()).data()?.baseline.tokenPolicy).toBeUndefined();
    await ref.delete();
    expect((await getScheduleCore(db)).revision).toBe(0);
    expect(await setScheduleCore(db, { expectedRevision: 0, baseline: sampleBaseline })).toEqual({ wrote: ['baseline'], revision: 1 });
    expect((await ref.get()).data()).toMatchObject({ baseline: sampleBaseline, fixtures: [], occurrences: [], oneoffs: [], revision: 1 });
  });

  it('projects only the winning concurrent baseline to kiosk windows and preserves unrelated fields', async () => {
    const ref = db.doc('appConfig/kiosk');
    await ref.set({ nightStart: '19:30', theme: 'electric', custom: { fade: 10 } });
    const candidates = ['07:00', '07:20'].map(wake => {
      const baseline = structuredClone(sampleBaseline);
      baseline.frames.school.wake = wake;
      baseline.frames.school.sleep = '21:00';
      const anchor = baseline.frames.school.anchors.find(item => item.role === 'block' && item.end)!;
      anchor.at = '08:30';
      anchor.end = '14:45';
      return baseline;
    });
    const results = await Promise.all(candidates.map(baseline => ADMIN_OPS.setSchedule(db, { expectedRevision: 0, baseline })));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = candidates[results.findIndex(result => result.status === 200)];
    expect(await getScheduleCore(db)).toMatchObject({ baseline: winner, revision: 1 });
    expect(await previewDayCore(db, WED)).toMatchObject({ revision: 1 });
    expect((await ref.get()).data()).toEqual({
      wake: winner.frames.school.wake, bedtime: '21:00', schoolStart: '08:30', schoolEnd: '14:45',
      nightStart: '19:30', theme: 'electric', custom: { fade: 10 },
    });
  });

  it('leaves kiosk windows and source untouched on an invalid baseline or invalid merged patch', async () => {
    const kiosk = db.doc('appConfig/kiosk');
    await kiosk.set({ wake: '08:00', nightStart: '20:30' });
    const configBefore = (await kiosk.get()).data();
    const sourceBefore = await getScheduleCore(db);
    const invalid = structuredClone(sampleBaseline);
    invalid.frames.school.wake = '25:00';
    expect((await ADMIN_OPS.setSchedule(db, { expectedRevision: 0, baseline: invalid })).status).toBe(400);
    expect((await ADMIN_OPS.setSchedule(db, {
      expectedRevision: 0, baseline: sampleBaseline, occurrences: [{ fixtureId: 'missing-fixture', date: WED }],
    })).status).toBe(400);
    expect((await kiosk.get()).data()).toEqual(configBefore);
    expect(await getScheduleCore(db)).toEqual(sourceBefore);
  });

  it('commits a valid baseline without a school block without changing kiosk windows', async () => {
    const ref = db.doc('appConfig/kiosk');
    const config = { wake: '06:20', bedtime: '21:45', nightStart: '20:00', schoolStart: '08:15', schoolEnd: '14:30' };
    await ref.set(config);
    const baseline = structuredClone(sampleBaseline);
    baseline.frames.school.anchors = [];
    expect(await setScheduleCore(db, { expectedRevision: 0, baseline })).toEqual({ wrote: ['baseline'], revision: 1 });
    expect((await ref.get()).data()).toEqual(config);
  });

  it('projects the school anchor by its tag, not the first block anchor', async () => {
    const ref = db.doc('appConfig/kiosk');
    const baseline = structuredClone(sampleBaseline);
    baseline.frames.school.anchors = [
      { id: 'swim', label: 'Swim', tag: 'swim', role: 'block', at: '07:00', end: '07:40' },
      ...baseline.frames.school.anchors,
    ];
    await setScheduleCore(db, { expectedRevision: 0, baseline });
    const school = sampleBaseline.frames.school.anchors.find((a) => a.tag === 'school')!;
    expect((await ref.get()).data()).toMatchObject({ schoolStart: school.at, schoolEnd: school.end });
  });

  it('preview compiles a day like the kiosk (Wed practice: dinner early, HW late)', async () => {
    const p = await previewDayCore(db, WED);
    const byId = Object.fromEntries(p.phases.map((x) => [x.id, x]));
    expect(byId['soccer-practice'].start).toBe('18:00');
    const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    expect(toMin(byId.dinner.end)).toBeLessThanOrEqual(toMin('17:30'));
    expect(toMin(byId.hw.start)).toBeGreaterThanOrEqual(toMin('19:30'));
  });

  it('preview reflects a dayState flip', async () => {
    await setDayStateAdminCore(db, { date: WED, choices: { 'soccer-practice~dinner': 'before' } });
    const p = await previewDayCore(db, WED);
    const dinner = p.phases.find((x) => x.id === 'dinner')!;
    expect(Number(dinner.start.slice(0, 2))).toBeGreaterThanOrEqual(19); // dinner now after practice
  });

  it('preview applies skipped outcomes and the current token bonus', async () => {
    await setScheduleCore(db, {
      expectedRevision: 0,
      baseline: { ...sampleBaseline, tokenPolicy: { bedtimeMinutesPerToken: 5, bedtimeMaxBonus: 15 } },
    });
    await db.doc(`dayState/${WED}`).set({ date: WED, done: ['shower'], skipped: ['shower'], tokens: 2, held: true });
    const preview = await previewDayCore(db, WED);
    expect(preview).toMatchObject({ done: [], skipped: ['shower'], tokens: 2, held: true });
    expect(preview.phases.some(phase => phase.id === 'shower')).toBe(false);
    expect(preview.phases.at(-1)?.end).toBe('21:10');
  });

  it('sendNudge validates and writes', async () => {
    const r = await sendNudgeCore(db, { context: 'school', from: 'dad', text: 'Go get em' });
    expect(r.id).toBeTruthy();
    const doc = (await db.collection('nudges').doc(r.id).get()).data();
    expect(doc?.from).toBe('dad');
    await expect(sendNudgeCore(db, { context: 'nope', from: 'dad', text: 'x' })).rejects.toBeInstanceOf(ServiceError);
    await expect(sendNudgeCore(db, { context: 'free', from: 'stranger', text: 'x' })).rejects.toBeInstanceOf(ServiceError);
  });

  it('setDayState merges done + choices', async () => {
    await setDayStateAdminCore(db, { date: WED, done: ['shower'] });
    await setDayStateAdminCore(db, { date: WED, choices: { 'soccer-practice~dinner': 'after' } });
    const d = (await db.collection('dayState').doc(WED).get()).data();
    expect(d?.done).toEqual(['shower']);
    expect(d?.choices).toEqual({ 'soccer-practice~dinner': 'after' });
  });
});
