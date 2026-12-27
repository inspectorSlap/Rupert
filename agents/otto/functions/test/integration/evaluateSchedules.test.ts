import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { evaluateSchedulesCore } from '../../src/services/schedules';
import type { Checklist, Gate, Reminder } from '../../src/lib/types';

const PROJECT = 'demo-otto';
const TZ = 'America/New_York';
const DAILY_7AM = 'DTSTART:20260101T070000\nRRULE:FREQ=DAILY'; // 7am local → 12:00Z (EST)

let app: App;
let db: Firestore;

async function clearFirestore(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
  await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
    method: 'DELETE',
  });
}

const D = (iso: string) => new Date(iso);
const setWatermark = (iso: string) =>
  db.collection('system').doc('scheduler').set({ lastEvaluatedAt: Timestamp.fromDate(D(iso)) });

async function seedChecklist(id: string, o: Partial<Checklist>): Promise<void> {
  const base: Checklist = {
    title: 'T',
    icon: '',
    schedule: { rrule: DAILY_7AM, tz: TZ },
    items: [{ id: 'a', label: 'A', icon: '', order: 0 }],
    gateOnComplete: null,
    active: false,
    activatedAt: null,
  };
  await db.collection('checklists').doc(id).set({ ...base, ...o });
}

async function seedReminder(id: string, o: Partial<Reminder>): Promise<void> {
  const base: Reminder = {
    title: 'R',
    body: '',
    icon: '',
    schedule: { rrule: DAILY_7AM, tz: TZ },
    level: 'banner',
    requiresAck: false,
    state: 'idle',
    snoozedUntil: null,
  };
  await db.collection('reminders').doc(id).set({ ...base, ...o });
}

const getDoc = async (path: string) => (await db.doc(path).get()).data();

beforeAll(() => {
  app = initializeApp({ projectId: PROJECT }, 'itest-evaluate');
  db = getFirestore(app);
});
afterAll(async () => {
  await deleteApp(app);
});
beforeEach(async () => {
  await clearFirestore();
});

describe('evaluateSchedulesCore — checklist activation', () => {
  it('activates a checklist whose RRULE fired and creates its run', async () => {
    await seedChecklist('morning', {});
    await setWatermark('2026-01-15T11:59:00Z');

    const r = await evaluateSchedulesCore(db, D('2026-01-15T12:00:30Z'));
    expect(r.activated).toContain('morning');
    expect(r.runsCreated).toContain('morning_2026-01-15');

    const cl = (await getDoc('checklists/morning')) as Checklist;
    expect(cl.active).toBe(true);
    expect((cl.activatedAt as Timestamp).toDate().toISOString()).toBe('2026-01-15T12:00:00.000Z');

    const run = await getDoc('checklistRuns/morning_2026-01-15');
    expect(run?.completedItems).toEqual([]);
    expect(run?.completedAt).toBeNull();
    expect(run?.onTime).toBe(false);
  });

  it('does not re-activate or duplicate the run on a later tick in the same window-gap', async () => {
    await seedChecklist('morning', {});
    await setWatermark('2026-01-15T11:59:00Z');
    await evaluateSchedulesCore(db, D('2026-01-15T12:00:30Z')); // activates; watermark → 12:00:30Z

    const r2 = await evaluateSchedulesCore(db, D('2026-01-15T12:01:30Z')); // no new fire
    expect(r2.activated).not.toContain('morning');
    expect(r2.runsCreated).toHaveLength(0);
  });

  it('deactivates a checklist whose activation is from a previous local day', async () => {
    await seedChecklist('morning', {
      active: true,
      activatedAt: Timestamp.fromDate(D('2026-01-14T12:00:00Z')), // yesterday
    });
    await setWatermark('2026-01-15T17:59:00Z'); // window far from the 7am fire

    const r = await evaluateSchedulesCore(db, D('2026-01-15T18:00:30Z'));
    expect(r.deactivated).toContain('morning');
    expect(((await getDoc('checklists/morning')) as Checklist).active).toBe(false);
  });
});

describe('evaluateSchedulesCore — gates & device liveness', () => {
  it('re-locks a gate past its autoLockAt', async () => {
    const gate: Gate = {
      label: 'TV',
      unlocked: true,
      unlockedBy: 'parent',
      autoLockAt: Timestamp.fromDate(D('2026-01-15T10:00:00Z')),
      linkedChecklistId: null,
    };
    await db.collection('gates').doc('tv').set(gate);
    await setWatermark('2026-01-15T11:59:00Z');

    const r = await evaluateSchedulesCore(db, D('2026-01-15T12:00:30Z'));
    expect(r.gatesRelocked).toContain('tv');
    const after = (await getDoc('gates/tv')) as Gate;
    expect(after.unlocked).toBe(false);
    expect(after.autoLockAt).toBeNull();
  });

  it('marks the device offline when the heartbeat is stale, online when fresh', async () => {
    const now = D('2026-01-15T12:00:30Z');
    await setWatermark('2026-01-15T11:59:00Z');

    await db.collection('deviceState').doc('kiosk').set({
      lastHeartbeat: Timestamp.fromDate(D('2026-01-15T11:50:00Z')), // 10 min stale
      online: true,
    });
    const stale = await evaluateSchedulesCore(db, now);
    expect(stale.deviceOnline).toBe(false);
    expect((await getDoc('deviceState/kiosk'))?.online).toBe(false);

    await db.collection('deviceState').doc('kiosk').set({
      lastHeartbeat: Timestamp.fromDate(D('2026-01-15T12:00:00Z')), // 30s fresh
      online: false,
    });
    const fresh = await evaluateSchedulesCore(db, now);
    expect(fresh.deviceOnline).toBe(true);
    expect((await getDoc('deviceState/kiosk'))?.online).toBe(true);
  });
});

describe('evaluateSchedulesCore — reminders', () => {
  it('fires recurring, one-shot, and snooze-expired reminders', async () => {
    await seedReminder('brush', { schedule: { rrule: DAILY_7AM, tz: TZ }, requiresAck: true }); // recurring 7am
    await seedReminder('dentist', { schedule: { at: Timestamp.fromDate(D('2026-01-15T12:00:10Z')) } }); // one-shot
    await seedReminder('snoozed', {
      state: 'snoozed',
      snoozedUntil: Timestamp.fromDate(D('2026-01-15T12:00:05Z')),
      schedule: { at: Timestamp.fromDate(D('2030-01-01T00:00:00Z')) }, // far future; only snooze should fire it
    });
    await setWatermark('2026-01-15T11:59:00Z');

    const r = await evaluateSchedulesCore(db, D('2026-01-15T12:00:30Z'));
    expect(r.remindersFired.sort()).toEqual(['brush', 'dentist', 'snoozed']);
    expect((await getDoc('reminders/brush'))?.state).toBe('firing');
    expect((await getDoc('reminders/snoozed'))?.state).toBe('firing');
    expect((await getDoc('reminders/snoozed'))?.snoozedUntil).toBeNull();
  });

  it('does not re-fire a reminder already in the firing state', async () => {
    await seedReminder('brush', { state: 'firing' });
    await setWatermark('2026-01-15T11:59:00Z');
    const r = await evaluateSchedulesCore(db, D('2026-01-15T12:00:30Z'));
    expect(r.remindersFired).not.toContain('brush');
  });
});
