import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { completeItemCore } from '../../src/services/checklists';
import { ServiceError } from '../../src/lib/errors';
import type { Checklist, Gate } from '../../src/lib/types';

// Emulator integration for the completeItem vertical (service core + gate engine).
// FIRESTORE_EMULATOR_HOST is set by `firebase emulators:exec` (npm run test:integration).

const PROJECT = 'demo-otto';
const TZ = 'America/New_York';
// Same local day (EST) as the seeded activation, so completions are "on time".
const NOW = new Date('2026-01-15T12:05:00Z');

let app: App;
let db: Firestore;

async function clearFirestore(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
  await fetch(
    `http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
}

async function seedChecklist(id: string, overrides: Partial<Checklist>): Promise<void> {
  const base: Checklist = {
    title: 'T',
    icon: '',
    schedule: { rrule: 'DTSTART:20260101T070000\nRRULE:FREQ=DAILY', tz: TZ },
    items: [{ id: 'a', label: 'A', icon: '', order: 0 }],
    gateOnComplete: null,
    active: true,
    activatedAt: Timestamp.fromDate(new Date('2026-01-15T12:00:00Z')),
  };
  await db.collection('checklists').doc(id).set({ ...base, ...overrides });
}

async function seedGate(id: string): Promise<void> {
  const gate: Gate = {
    label: 'G',
    unlocked: false,
    unlockedBy: 'schedule',
    autoLockAt: null,
    linkedChecklistId: null,
  };
  await db.collection('gates').doc(id).set(gate);
}

const getGate = async (id: string): Promise<Gate> =>
  (await db.collection('gates').doc(id).get()).data() as Gate;

beforeAll(() => {
  app = initializeApp({ projectId: PROJECT }, 'itest-completeItem');
  db = getFirestore(app);
});
afterAll(async () => {
  await deleteApp(app);
});
beforeEach(async () => {
  await clearFirestore();
});

describe('completeItemCore', () => {
  it('single-item checklist completes and unlocks its linked gate', async () => {
    await seedGate('screen-time');
    await seedChecklist('morning', {
      items: [{ id: 'a', label: 'A', icon: '', order: 0 }],
      gateOnComplete: 'screen-time',
    });

    const res = await completeItemCore(db, { checklistId: 'morning', itemId: 'a' }, NOW);
    expect(res.complete).toBe(true);
    expect(res.unlockedGateId).toBe('screen-time');
    expect(res.runId).toBe('morning_2026-01-15');

    const gate = await getGate('screen-time');
    expect(gate.unlocked).toBe(true);
    expect(gate.unlockedBy).toBe('checklist');

    const run = (await db.collection('checklistRuns').doc('morning_2026-01-15').get()).data();
    expect(run?.completedItems).toEqual(['a']);
    expect(run?.completedAt).not.toBeNull();
    expect(run?.onTime).toBe(true);
  });

  it('multi-item: the gate stays locked until the final item', async () => {
    await seedGate('games');
    await seedChecklist('chores', {
      items: [
        { id: 'a', label: 'A', icon: '', order: 0 },
        { id: 'b', label: 'B', icon: '', order: 1 },
      ],
      gateOnComplete: 'games',
    });

    const r1 = await completeItemCore(db, { checklistId: 'chores', itemId: 'a' }, NOW);
    expect(r1.complete).toBe(false);
    expect(r1.unlockedGateId).toBeNull();
    expect((await getGate('games')).unlocked).toBe(false);

    const r2 = await completeItemCore(db, { checklistId: 'chores', itemId: 'b' }, NOW);
    expect(r2.complete).toBe(true);
    expect(r2.unlockedGateId).toBe('games');
    expect((await getGate('games')).unlocked).toBe(true);
  });

  it('is idempotent — resending an item never duplicates or re-unlocks', async () => {
    await seedGate('g');
    await seedChecklist('c', {
      items: [{ id: 'a', label: 'A', icon: '', order: 0 }],
      gateOnComplete: 'g',
    });

    await completeItemCore(db, { checklistId: 'c', itemId: 'a' }, NOW);
    // Manually re-lock so a phantom second unlock would be detectable.
    await db.collection('gates').doc('g').set({ unlocked: false }, { merge: true });

    const again = await completeItemCore(db, { checklistId: 'c', itemId: 'a' }, NOW);
    expect(again.alreadyComplete).toBe(true);
    expect(again.unlockedGateId).toBeNull();
    expect(again.completedItems).toEqual(['a']);
    expect((await getGate('g')).unlocked).toBe(false); // no phantom re-unlock
  });

  it('rejects an unknown checklist and an invalid item', async () => {
    await seedChecklist('c', { items: [{ id: 'a', label: 'A', icon: '', order: 0 }] });
    await expect(
      completeItemCore(db, { checklistId: 'nope', itemId: 'a' }, NOW),
    ).rejects.toBeInstanceOf(ServiceError);
    await expect(
      completeItemCore(db, { checklistId: 'c', itemId: 'zzz' }, NOW),
    ).rejects.toBeInstanceOf(ServiceError);
  });
});
