import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import type { CallableRequest } from 'firebase-functions/v2/https';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocsFromServer,
  setDoc,
  setLogLevel,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { firestoreRules } from '../helpers/installation';
import { requireOperator } from '../../src/platform/operator-auth';

const PROJECT_ID = 'demo-rupert-pm-rules';
const hostMatch = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(process.env.FIRESTORE_EMULATOR_HOST ?? '');
const port = Number(hostMatch?.[1]);
if (!hostMatch || port > 65_535) {
  throw new Error('A loopback FIRESTORE_EMULATOR_HOST is required. Run npm run test:rules from functions/.');
}
const rules = firestoreRules();

type Operation = 'get' | 'list' | 'create' | 'update' | 'delete';
const read = ['get', 'list'] as const;
const allOperations = [...read, 'create', 'update', 'delete'] as const;
const collectionMatrix: Record<string, readonly Operation[]> = {
  classifications: read,
  alerts: [...read, 'update', 'delete'],
  processed_messages: [],
  operationClaims: [],
  judge_jobs: [],
  lensRawRequests: [],
  config: [],
  traces: read,
  senders: read,
  brands: read,
  clickupLists: read,
  clickupStatusMeanings: [],
  reminders: read,
  smsSenders: allOperations,
  knownContacts: read,
  transcriptPushLog: read,
  wisprConnection: [],
  meetingWatch: [],
  meetingChecks: [],
  transcriptRuns: [],
  clickupTasks: read,
  emailDrafts: read,
  calendarBookings: read,
  pendingMeetings: read,
  userPreferences: [],
  learningEvents: [],
  dailyDigests: [...read, 'update'],
  settings: read,
  pendingConditions: read,
  evalRuns: read,
  personas: read,
  modes: read,
  bookingOperations: [],
  bookingPreviews: [],
  bookingConversationState: [],
  transcriptAnalyses: [],
  transcriptPushOperations: [],
  pendingAutoSend: [],
  swarmBookingProposals: [],
  unknownCollection: [],
  'settings/appConfig/nestedCollection': [],
};

const workEmail = 'robin.ellis@northstar.example';
const personalEmail = 'robin.personal@example.com';
const verifiedGoogle = { email: workEmail, email_verified: true, firebase: { sign_in_provider: 'google.com' } };
const outsider = { ...verifiedGoogle, email: 'fixture-outsider@example.test' };
const spoofedPayload = { ...verifiedGoogle, auth: { token: verifiedGoogle } };

let testEnv: RulesTestEnvironment | undefined;
let anonymousDb: Firestore;
let outsiderDb: Firestore;
let operatorDb: Firestore;

function fixtureId(path: string): string {
  return path === 'settings' ? 'appConfig' : 'existing';
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules, host: '127.0.0.1', port } });
  await testEnv.clearFirestore();
  setLogLevel('silent');
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    for (const path of Object.keys(collectionMatrix)) {
      batch.set(doc(db, path, fixtureId(path)), { seeded: true });
    }
    await batch.commit();
  });
  anonymousDb = testEnv.unauthenticatedContext().firestore();
  outsiderDb = testEnv.authenticatedContext('fixture-outsider', outsider).firestore();
  operatorDb = testEnv.authenticatedContext('fixture-operator', verifiedGoogle).firestore();
});

afterAll(async () => {
  await testEnv?.cleanup();
});

function exercise(db: Firestore, path: string, operation: Operation): Promise<unknown> {
  const ref = doc(db, path, fixtureId(path));
  switch (operation) {
    case 'get': return getDocFromServer(ref);
    case 'list': return getDocsFromServer(collection(db, path));
    case 'create': return setDoc(doc(db, path, 'new'), spoofedPayload);
    case 'update': return updateDoc(ref, spoofedPayload);
    case 'delete': return deleteDoc(ref);
  }
}

describe('direct Firestore dashboard access', () => {
  it('covers every collection matched in the rules', () => {
    const matchedCollections = [...rules.matchAll(/^    match \/([^/{]+)\/\{\w+\} \{/gm)].map(([, path]) => path);
    const unlistedPaths = ['bookingOperations', 'bookingPreviews', 'bookingConversationState', 'transcriptAnalyses', 'transcriptPushOperations', 'pendingAutoSend', 'swarmBookingProposals', 'unknownCollection', 'settings/appConfig/nestedCollection'];
    expect(Object.keys(collectionMatrix).filter(path => !unlistedPaths.includes(path)).sort())
      .toEqual(matchedCollections.sort());
  });

  it.each(Object.entries(collectionMatrix))('%s preserves the operation matrix for operators only', async (path, allowed) => {
    for (const operation of allOperations) {
      await assertFails(exercise(anonymousDb, path, operation));
      await assertFails(exercise(outsiderDb, path, operation));
      const check = allowed.includes(operation) ? assertSucceeds : assertFails;
      await check(exercise(operatorDb, path, operation));
    }
  });
});

describe('Firestore and callable identity policy parity', () => {
  it.each([
    ['verified work Google account', verifiedGoogle, true],
    ['verified personal Google account', { ...verifiedGoogle, email: personalEmail }, true],
    ['mixed-case work email', { ...verifiedGoogle, email: workEmail.toUpperCase() }, true],
    ['mixed-case personal email', { ...verifiedGoogle, email: personalEmail.toUpperCase() }, true],
    ['anonymous', null, false],
    ['verified outsider', outsider, false],
    ['unverified email', { ...verifiedGoogle, email_verified: false }, false],
    ['missing verification', { email: workEmail, firebase: verifiedGoogle.firebase }, false],
    ['non-boolean verification', { ...verifiedGoogle, email_verified: 'true' }, false],
    ['missing email', { email_verified: true, firebase: verifiedGoogle.firebase }, false],
    ['non-string email', { ...verifiedGoogle, email: [workEmail] }, false],
    ['different provider', { ...verifiedGoogle, firebase: { sign_in_provider: 'password' } }, false],
    ['missing Firebase identity', { email: workEmail, email_verified: true }, false],
    ['missing sign-in provider', { ...verifiedGoogle, firebase: {} }, false],
  ] as const)('%s', async (_label, token, allowed) => {
    const request = { auth: token && { uid: 'fixture-policy', token }, data: spoofedPayload } as unknown as CallableRequest;
    const assertCallable = expect(() => requireOperator(request));
    if (allowed) assertCallable.not.toThrow();
    else assertCallable.toThrow();

    const context = token === null
      ? testEnv!.unauthenticatedContext()
      : testEnv!.authenticatedContext(
        'fixture-policy',
        token as Parameters<RulesTestEnvironment['authenticatedContext']>[1],
      );
    const ref = doc(context.firestore(), 'settings', 'policy-fixture');
    const check = allowed ? assertSucceeds : assertFails;
    await check(getDocFromServer(ref));
    await assertFails(setDoc(ref, spoofedPayload));
  });
});

describe('server-authoritative fields', () => {
  it('permits dismissing a meeting but never changing its slot, attendee or booked status', async () => {
    await testEnv!.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), 'pendingMeetings', 'dismiss-test'), { status: 'pending', fromEmail: 'guest@example.test', proposedSlots: [{ start: 'future' }] });
    });
    const ref = doc(operatorDb, 'pendingMeetings', 'dismiss-test');
    await assertFails(updateDoc(ref, { fromEmail: 'other@example.test' }));
    await assertFails(updateDoc(ref, { status: 'declined', proposedSlots: [] }));
    await assertFails(updateDoc(ref, { status: 'booked' }));
    await assertSucceeds(updateDoc(ref, { status: 'declined' }));
    await assertFails(updateDoc(ref, { status: 'pending' }));
  });
  it('permits draft dismissal but prevents forging delivery state', async () => {
    const ref = doc(operatorDb, 'emailDrafts', 'existing');
    await assertFails(updateDoc(ref, { autoSent: true }));
    await assertFails(updateDoc(ref, { dismissed: true, draftId: 'fake' }));
    await assertSucceeds(updateDoc(ref, { dismissed: true }));
    await assertFails(updateDoc(ref, { dismissed: false }));
  });
});
