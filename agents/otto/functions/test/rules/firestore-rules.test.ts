import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, getDocFromServer, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Emulator-backed rules tests ("rules block device-user writes
// everywhere"). Runs under `firebase emulators:exec` via `npm run test:rules`,
// which sets FIRESTORE_EMULATOR_HOST; cwd is functions/, so the rules file is ../.

const RULES = readFileSync(resolve(process.cwd(), '../firestore.rules'), 'utf8');
const [emuHost, emuPort] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');

// Every kiosk-readable collection (top-level doc path per collection).
const KIOSK_DOCS = [
  'appConfig/kiosk',
  'routine/current',
  'checklists/morning',
  'checklistRuns/morning_2026-09-12',
  'reminders/brush-teeth',
  'gates/screen-time',
  'messages/m1',
  'deviceState/kiosk',
  'chatSessions/s1',
  'chatSessions/s1/turns/t1',
];

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-otto',
    firestore: { rules: RULES, host: emuHost, port: Number(emuPort) },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  // Seed one doc per kiosk path with rules disabled, so read tests have content.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const path of KIOSK_DOCS) {
      await setDoc(doc(db, path), { seeded: true });
    }
    await setDoc(doc(db, 'deviceEnrollment/current'), { activeUid: 'kiosk' });
    await setDoc(doc(db, 'agentFailures/f1'), { seeded: true });
    await setDoc(doc(db, 'notes/n1'), { body: 'x', author: 'kid' });
    await setDoc(doc(db, 'dayState/2026-09-22'), { date: '2026-09-22', done: [], choices: {} });
    await setDoc(doc(db, 'nudges/n1'), { context: 'free', from: 'dad', text: 'hi' });
    await setDoc(doc(db, 'alarm/current'), { phase: 'idle' });
    await setDoc(doc(db, 'scheduleV2/current'), { revision: 7 });
  });
});

describe('nudges — device reads, but writes go through the admin API', () => {
  it('device can read nudges but not write them', async () => {
    const db = deviceDb();
    await assertSucceeds(getDoc(doc(db, 'nudges/n1')));
    await assertFails(setDoc(doc(db, 'nudges/n2'), { context: 'free', from: 'dad', text: 'x' }));
  });
  it('even a parent cannot write nudges directly (admin-API only)', async () => {
    await assertFails(setDoc(doc(parentDb(), 'nudges/n3'), { context: 'free', from: 'mom', text: 'y' }));
  });
});

describe('dayState — device reads, but writes go through the markDone/setChoice callables', () => {
  it('device can read dayState but not write it', async () => {
    const db = deviceDb();
    await assertSucceeds(getDoc(doc(db, 'dayState/2026-09-22')));
    await assertFails(setDoc(doc(db, 'dayState/2026-09-22'), { done: ['shower'] }));
  });
  it('even a parent cannot write dayState directly (callable-only)', async () => {
    await assertFails(setDoc(doc(parentDb(), 'dayState/2026-09-23'), { done: [] }));
  });
});

describe('notes — device reads, but writes go through the addNote callable', () => {
  it('device can read notes but not write them', async () => {
    const db = deviceDb();
    await assertSucceeds(getDoc(doc(db, 'notes/n1')));
    await assertFails(setDoc(doc(db, 'notes/n2'), { body: 'y', author: 'kid' }));
  });
  it('even a parent cannot write notes directly', async () => {
    await assertFails(setDoc(doc(parentDb(), 'notes/n3'), { body: 'z', author: 'kid' }));
  });
});

describe('badges — device reads, but writes go through the awardBadge callable', () => {
  it('device can read badges but not award itself one', async () => {
    const db = deviceDb();
    await assertSucceeds(getDoc(doc(db, 'badges/electrician-1')));
    await assertFails(setDoc(doc(db, 'badges/electrician-1'), { id: 'electrician-1', title: 'Electrician', level: 1 }));
  });
});

describe('riddles — device reads the riddle; the answers and outcomes are server-only', () => {
  it('device can read the current riddle but not mark it solved', async () => {
    const db = deviceDb();
    await assertSucceeds(getDoc(doc(db, 'riddles/current')));
    await assertFails(setDoc(doc(db, 'riddles/current'), { status: 'solved' }));
  });
  it('device can neither read nor write riddleLog (it holds the answers)', async () => {
    const db = deviceDb();
    await assertFails(getDoc(doc(db, 'riddleLog/r01')));
    await assertFails(setDoc(doc(db, 'riddleLog/r01'), { outcome: 'solved' }));
  });
});

describe('alarm — device reads, but writes go through setAlarm / alarmAction / alarmTick', () => {
  it('device can read the alarm but not write it (the 7:40 cap lives in setAlarm)', async () => {
    const db = deviceDb();
    await assertSucceeds(getDoc(doc(db, 'alarm/current')));
    await assertFails(setDoc(doc(db, 'alarm/config'), { schoolTime: '09:00' }));
  });
  it('even a parent cannot write the alarm directly', async () => {
    await assertFails(setDoc(doc(parentDb(), 'alarm/config'), { schoolTime: '09:00' }));
  });
});

const deviceDb = () => testEnv.authenticatedContext('kiosk', { device: 'otto-kiosk' }).firestore();
const parentDb = () => testEnv.authenticatedContext('a-parent', { role: 'parent' }).firestore();
const strangerDb = () => testEnv.authenticatedContext('nobody', {}).firestore();
const anonDb = () => testEnv.unauthenticatedContext().firestore();

describe('schedule source — every mutation uses the server validation and revision check', () => {
  it('enrolled device and parent can read but cannot create, replace or delete a source', async () => {
    for (const db of [deviceDb(), parentDb()]) {
      await assertSucceeds(getDoc(doc(db, 'scheduleV2/current')));
      await assertFails(setDoc(doc(db, 'scheduleV2/current'), { revision: 8, oneoffs: [] }));
      await assertFails(setDoc(doc(db, 'scheduleV2/other'), { revision: 0 }));
      await assertFails(deleteDoc(doc(db, 'scheduleV2/current')));
    }
  });

  it('anonymous and unrelated users cannot read or mutate the source', async () => {
    for (const db of [anonDb(), strangerDb()]) {
      await assertFails(getDoc(doc(db, 'scheduleV2/current')));
      await assertFails(setDoc(doc(db, 'scheduleV2/current'), { revision: 8 }));
    }
  });
});

describe('device (otto-kiosk) — read-only everywhere', () => {
  it('can READ every kiosk collection', async () => {
    const db = deviceDb();
    for (const path of KIOSK_DOCS) {
      await assertSucceeds(getDoc(doc(db, path)));
    }
  });

  it('is DENIED writes to every kiosk collection (the core directive)', async () => {
    const db = deviceDb();
    for (const path of KIOSK_DOCS) {
      await assertFails(setDoc(doc(db, path), { tampered: true }));
    }
  });

  it('cannot touch agentFailures (internal only)', async () => {
    const db = deviceDb();
    await assertFails(getDoc(doc(db, 'agentFailures/f1')));
    await assertFails(setDoc(doc(db, 'agentFailures/f2'), { x: 1 }));
  });
});

describe('parent (role: parent) — read/write kiosk collections', () => {
  it('can read and write kiosk collections', async () => {
    const db = parentDb();
    for (const path of KIOSK_DOCS) {
      await assertSucceeds(getDoc(doc(db, path)));
      if (path.startsWith('messages/')) await assertFails(setDoc(doc(db, path), { byParent: true }));
      else await assertSucceeds(setDoc(doc(db, path), { byParent: true }));
    }
  });

  it('still cannot touch agentFailures', async () => {
    const db = parentDb();
    await assertFails(getDoc(doc(db, 'agentFailures/f1')));
  });
});

describe('no public access', () => {
  it('judge evidence and riddle reservation receipts deny every client role', async () => {
    for (const db of [deviceDb(), parentDb(), anonDb(), strangerDb()]) {
      for (const path of ['judge_jobs/job1', 'judge_images/chunk1', 'riddleLog/r01', 'riddleOperations/guess1']) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { status: 'done' }));
        await assertFails(deleteDoc(doc(db, path)));
      }
    }
  });

  it('alarm action receipts, test snapshots and room ownership deny every client role', async () => {
    for (const db of [deviceDb(), parentDb(), anonDb(), strangerDb()]) {
      for (const path of ['alarmOperations/op1', 'alarmTestSessions/session1', 'roomLightOperations/current']) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { owner: 'forged' }));
      }
    }
  });

  it('mail operations, intake receipts and retry state are inaccessible to every client role', async () => {
    for (const db of [deviceDb(), parentDb(), anonDb(), strangerDb()]) {
      for (const path of ['mailOperations/send1', 'mailOperations/normal-rate', 'mailInbox/account',
        'mailInbox/account/pending/uid1', 'mailInbox/account/receipts/uid1']) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { forged: true }));
      }
    }
  });
  it('unauthenticated is denied read and write', async () => {
    const db = anonDb();
    await assertFails(getDoc(doc(db, 'appConfig/kiosk')));
    await assertFails(setDoc(doc(db, 'appConfig/kiosk'), { x: 1 }));
  });

  it('an authenticated user without device/parent claims is denied', async () => {
    const db = strangerDb();
    await assertFails(getDoc(doc(db, 'checklists/morning')));
    await assertFails(setDoc(doc(db, 'checklists/morning'), { x: 1 }));
  });
});

describe('sanity', () => {
  it('loaded the real rules file', () => {
    expect(RULES).toContain('match /deviceEnrollment/{id}');
  });
});

describe('active kiosk enrollment', () => {
  it('requires both the kiosk claim and the current registry UID', async () => {
    const stale = testEnv.authenticatedContext('otto-kiosk-device', { device: 'otto-kiosk' }).firestore();
    const noClaim = testEnv.authenticatedContext('kiosk').firestore();
    await assertFails(getDocFromServer(doc(stale, 'appConfig/kiosk')));
    await assertFails(getDocFromServer(doc(noClaim, 'appConfig/kiosk')));
  });

  it('revokes server access for the same authenticated session immediately', async () => {
    const ref = doc(deviceDb(), 'appConfig/kiosk');
    await assertSucceeds(getDocFromServer(ref));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'deviceEnrollment/current'), { activeUid: null });
    });
    await assertFails(getDocFromServer(ref));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await deleteDoc(doc(ctx.firestore(), 'deviceEnrollment/current'));
    });
    await assertFails(getDocFromServer(ref));
  });

  it('keeps the enrollment registry private and unwritable by any client', async () => {
    for (const db of [deviceDb(), parentDb(), testEnv.unauthenticatedContext().firestore()]) {
      const ref = doc(db, 'deviceEnrollment/current');
      await assertFails(getDocFromServer(ref));
      await assertFails(setDoc(ref, { activeUid: 'kiosk' }));
    }
  });
});
