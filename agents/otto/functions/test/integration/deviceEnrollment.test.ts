import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { awardTokens } from '../../src/callables/awardTokens';
import { heartbeat } from '../../src/callables/heartbeat';
import { provisionDevice } from '../../src/callables/provisionDevice';
import { resumeDevice } from '../../src/callables/resumeDevice';
import {
  ENROLLMENT_CALLER_FAILURES, deviceEnrollmentRef, formatEnrollmentCode, issueDeviceEnrollment as issueWithExpiry,
  revokeDeviceEnrollment,
} from '../../src/lib/device-enrollment';

const issueDeviceEnrollment = async (store: Firestore) => (await issueWithExpiry(store)).code;

const auth = vi.hoisted(() => ({
  createUser: vi.fn(),
  getUser: vi.fn(),
  setCustomUserClaims: vi.fn(),
  createCustomToken: vi.fn(),
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }));
vi.mock('../../src/lib/runtime', () => ({ REGION: 'us-central1', getDb: () => db }));

let app: App;
let db: Firestore;
const date = '2026-11-19';
const deviceState = () => db.doc('deviceState/kiosk');
const dayState = () => db.doc(`dayState/${date}`);

function request(data: unknown, uid?: string, claim = true, ip = '127.0.0.1', forwardedFor?: string): CallableRequest<unknown> {
  return {
    data,
    rawRequest: { ip, headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {} } as unknown as CallableRequest<unknown>['rawRequest'],
    ...(uid ? { auth: { uid, token: { ...(claim && { device: 'otto-kiosk' }) } } } : {}),
  } as CallableRequest<unknown>;
}

beforeAll(() => {
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Device enrollment integration requires a loopback Firestore emulator.');
  }
  app = initializeApp({ projectId: 'demo-otto' }, 'itest-enrollment');
  db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  vi.resetAllMocks();
  auth.createCustomToken.mockResolvedValue('signed-kiosk-token');
  auth.getUser.mockResolvedValue({ customClaims: { device: 'otto-kiosk' } });
  await Promise.all([revokeDeviceEnrollment(db), deviceState().delete(), dayState().delete(),
    db.recursiveDelete(db.collection('deviceEnrollmentAttempts'))]);
});

it('rejects an anonymous legacy public key and wrong or expired code without minting', async () => {
  const code = await issueDeviceEnrollment(db);
  const stored = (await deviceEnrollmentRef(db).get()).data();
  expect(JSON.stringify(stored)).not.toContain(code);
  expect(stored?.codeHash).toMatch(/^[0-9a-f]{64}$/);
  expect(stored?.expiresAtMs - Date.now()).toBeGreaterThan(29 * 60_000);
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
  await expect(provisionDevice.run(request({ key: 'otto-kiosk-provision-2026' })))
    .rejects.toMatchObject({ code: 'permission-denied' });
  await expect(provisionDevice.run(request({ code: 'x'.repeat(43) })))
    .rejects.toMatchObject({ code: 'permission-denied' });
  await deviceEnrollmentRef(db).update({ expiresAtMs: Date.now() - 1 });
  await expect(provisionDevice.run(request({ code }))).rejects.toMatchObject({ code: 'permission-denied' });
  expect(auth.createUser).not.toHaveBeenCalled();
});

it('atomically consumes simultaneous redemption, persists the claim, and denies replay', async () => {
  const code = await issueDeviceEnrollment(db);
  const attempts = await Promise.allSettled([
    provisionDevice.run(request({ code })),
    provisionDevice.run(request({ code })),
  ]);
  expect(attempts.filter((result) => result.status === 'fulfilled'))
    .toEqual([{ status: 'fulfilled', value: { token: 'signed-kiosk-token', uid: expect.any(String), resume: expect.any(String) } }]);
  expect(attempts.find((result) => result.status === 'rejected'))
    .toMatchObject({ reason: { code: 'permission-denied' } });
  const uid = auth.createUser.mock.calls[0][0].uid as string;
  expect(auth.createUser).toHaveBeenCalledTimes(1);
  expect(auth.setCustomUserClaims).toHaveBeenCalledWith(uid, { device: 'otto-kiosk' });
  expect(auth.createCustomToken).toHaveBeenCalledWith(uid, { device: 'otto-kiosk' });
  expect((await deviceEnrollmentRef(db).get()).data()).toEqual({ activeUid: uid, resumeHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  await expect(provisionDevice.run(request({ code }))).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(heartbeat.run(request({}, uid))).resolves.toEqual({ ok: true });
});

it('revokes an in-progress mint and cannot revive the UID with the old code', async () => {
  const code = await issueDeviceEnrollment(db);
  auth.createCustomToken.mockImplementation(async () => {
    await revokeDeviceEnrollment(db);
    return 'signed-kiosk-token';
  });
  await expect(provisionDevice.run(request({ code }))).rejects.toMatchObject({ code: 'permission-denied' });
  const uid = auth.createUser.mock.calls[0][0].uid as string;
  await expect(heartbeat.run(request({}, uid))).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(provisionDevice.run(request({ code }))).rejects.toMatchObject({ code: 'permission-denied' });
  expect((await deviceState().get()).exists).toBe(false);
});

it('keeps the existing kiosk active until replacement activation, then retires its UID', async () => {
  await provisionDevice.run(request({ code: await issueDeviceEnrollment(db) }));
  const firstUid = auth.createUser.mock.calls[0][0].uid as string;
  const replacement = await issueDeviceEnrollment(db);
  await expect(heartbeat.run(request({}, firstUid))).resolves.toEqual({ ok: true });
  await provisionDevice.run(request({ code: replacement }));
  const secondUid = auth.createUser.mock.calls[1][0].uid as string;
  expect(firstUid).not.toBe(secondUid);
  await expect(heartbeat.run(request({}, firstUid))).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(heartbeat.run(request({}, secondUid))).resolves.toEqual({ ok: true });
});

it('rejects claim-only and revoked device access and leaves token balances unchanged', async () => {
  await deviceEnrollmentRef(db).set({ activeUid: 'active-device' });
  await dayState().set({ date, tokens: 3 });
  const payload = { date, amount: 100, reason: 'self-award' };
  await expect(awardTokens.run(request(payload))).rejects.toMatchObject({ code: 'unauthenticated' });
  await expect(awardTokens.run(request(payload, 'active-device', false)))
    .rejects.toMatchObject({ code: 'permission-denied' });
  await expect(awardTokens.run(request(payload, 'otto-kiosk-device')))
    .rejects.toMatchObject({ code: 'permission-denied' });
  await expect(awardTokens.run(request(payload, 'active-device')))
    .rejects.toMatchObject({ code: 'failed-precondition' });
  await revokeDeviceEnrollment(db);
  await expect(awardTokens.run(request(payload, 'active-device')))
    .rejects.toMatchObject({ code: 'permission-denied' });
  expect((await dayState().get()).data()).toEqual({ date, tokens: 3 });
});

it('burns a code after a signing failure while preserving the working kiosk', async () => {
  await provisionDevice.run(request({ code: await issueDeviceEnrollment(db) }));
  const activeUid = auth.createUser.mock.calls[0][0].uid as string;
  const replacement = await issueDeviceEnrollment(db);
  auth.createCustomToken.mockRejectedValueOnce(new Error('test signing failure'));
  await expect(provisionDevice.run(request({ code: replacement }))).rejects.toMatchObject({ code: 'unavailable' });
  const pendingUid = auth.createUser.mock.calls[1][0].uid as string;
  await expect(heartbeat.run(request({}, pendingUid))).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(heartbeat.run(request({}, activeUid))).resolves.toEqual({ ok: true });
  await expect(provisionDevice.run(request({ code: replacement }))).rejects.toMatchObject({ code: 'permission-denied' });
});

it('fences pending activation when an operator issues a newer code during mint', async () => {
  await provisionDevice.run(request({ code: await issueDeviceEnrollment(db) }));
  const activeUid = auth.createUser.mock.calls[0][0].uid as string;
  const replacement = await issueDeviceEnrollment(db);
  let latestCode: string | undefined;
  auth.createCustomToken.mockImplementationOnce(async () => {
    latestCode = await issueDeviceEnrollment(db);
    return 'signed-but-superseded';
  });

  await expect(provisionDevice.run(request({ code: replacement }))).rejects.toMatchObject({ code: 'permission-denied' });
  const pendingUid = auth.createUser.mock.calls[1][0].uid as string;
  await expect(heartbeat.run(request({}, pendingUid))).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(heartbeat.run(request({}, activeUid))).resolves.toEqual({ ok: true });
  await expect(provisionDevice.run(request({ code: latestCode }))).resolves.toMatchObject({ token: 'signed-kiosk-token' });
  await expect(heartbeat.run(request({}, activeUid))).rejects.toMatchObject({ code: 'permission-denied' });
});

it('accepts the code as a person types it: grouped, lower case, Crockford look-alikes', async () => {
  const code = await issueDeviceEnrollment(db);
  const typed = formatEnrollmentCode(code).toLowerCase().replace(/1/g, 'l').replace(/0/g, 'o');
  await expect(provisionDevice.run(request({ code: typed }))).resolves.toMatchObject({ token: 'signed-kiosk-token' });
});

it('limits wrong codes per caller without burning the code for everyone else', async () => {
  const code = await issueDeviceEnrollment(db);
  const wrong = code.startsWith('A') ? 'B' + code.slice(1) : 'A' + code.slice(1);
  for (let i = 0; i < ENROLLMENT_CALLER_FAILURES; i++) {
    await expect(provisionDevice.run(request({ code: wrong }, undefined, true, '203.0.113.9')))
      .rejects.toMatchObject({ code: 'permission-denied' });
  }
  // That caller is now held off, even with the right code…
  await expect(provisionDevice.run(request({ code }, undefined, true, '203.0.113.9')))
    .rejects.toMatchObject({ code: 'resource-exhausted' });
  expect(auth.createUser).not.toHaveBeenCalled();
  // …while the kiosk, from its own address, still enrolls with the same code.
  await expect(provisionDevice.run(request({ code }))).resolves.toMatchObject({ token: 'signed-kiosk-token' });
});

it('keys the limit on the address Google appends, not one the caller forges', async () => {
  const code = await issueDeviceEnrollment(db);
  const wrong = code.startsWith('A') ? 'B' + code.slice(1) : 'A' + code.slice(1);
  // The caller varies the first X-Forwarded-For entry; Google's front end appends the real one last.
  for (let i = 0; i < ENROLLMENT_CALLER_FAILURES; i++) {
    await expect(provisionDevice.run(request({ code: wrong }, undefined, true, '10.0.0.1', `198.51.100.${i}, 203.0.113.7`)))
      .rejects.toMatchObject({ code: 'permission-denied' });
  }
  await expect(provisionDevice.run(request({ code: wrong }, undefined, true, '10.0.0.1', '198.51.100.99, 203.0.113.7')))
    .rejects.toMatchObject({ code: 'resource-exhausted' });
  // Forging a parent's address as the first entry doesn't spend their tries.
  await expect(provisionDevice.run(request({ code }, undefined, true, '10.0.0.1', '203.0.113.7, 192.0.2.10')))
    .resolves.toMatchObject({ token: 'signed-kiosk-token' });
});

it('starts a clean count when a new code is issued', async () => {
  const first = await issueDeviceEnrollment(db);
  const wrong = first.startsWith('A') ? 'B' + first.slice(1) : 'A' + first.slice(1);
  for (let i = 0; i < ENROLLMENT_CALLER_FAILURES; i++) {
    await expect(provisionDevice.run(request({ code: wrong }))).rejects.toMatchObject({ code: 'permission-denied' });
  }
  await expect(provisionDevice.run(request({ code: first }))).rejects.toMatchObject({ code: 'resource-exhausted' });
  const reissued = await issueDeviceEnrollment(db);
  await expect(provisionDevice.run(request({ code: reissued }))).resolves.toMatchObject({ token: 'signed-kiosk-token' });
});

it('marks a not-enrolled answer so the kiosk can tell it from any other 403', async () => {
  await deviceEnrollmentRef(db).set({ activeUid: 'active-device' });
  await expect(heartbeat.run(request({}, 'otto-kiosk-other'))).rejects.toMatchObject({
    code: 'permission-denied', details: { reason: 'otto-device-not-enrolled' },
  });
  await expect(resumeDevice.run(request({ uid: 'otto-kiosk-other', resume: 'x'.repeat(43) }))).rejects.toMatchObject({
    code: 'permission-denied', details: { reason: 'otto-device-not-enrolled' },
  });
});

it('resumes the enrolled kiosk from its secret, and only until a revoke or a newer enrollment', async () => {
  const first = await provisionDevice.run(request({ code: await issueDeviceEnrollment(db) })) as { uid: string; resume: string };
  auth.createCustomToken.mockResolvedValue('resumed-token');
  await expect(resumeDevice.run(request({ uid: first.uid, resume: first.resume }))).resolves.toEqual({ token: 'resumed-token' });
  expect(auth.createCustomToken).toHaveBeenLastCalledWith(first.uid, { device: 'otto-kiosk' });

  // A lost Firebase user is recreated with its claim.
  auth.getUser.mockRejectedValueOnce({ code: 'auth/user-not-found' });
  await expect(resumeDevice.run(request({ uid: first.uid, resume: first.resume }))).resolves.toEqual({ token: 'resumed-token' });
  expect(auth.createUser).toHaveBeenLastCalledWith({ uid: first.uid });
  expect(auth.setCustomUserClaims).toHaveBeenLastCalledWith(first.uid, { device: 'otto-kiosk' });

  await expect(resumeDevice.run(request({ uid: first.uid, resume: 'x'.repeat(43) }))).rejects.toMatchObject({ code: 'permission-denied' });
  // Issuing a code alone leaves the kiosk enrolled and resumable.
  const replacement = await issueDeviceEnrollment(db);
  await expect(resumeDevice.run(request({ uid: first.uid, resume: first.resume }))).resolves.toEqual({ token: 'resumed-token' });
  const second = await provisionDevice.run(request({ code: replacement })) as { uid: string; resume: string };
  await expect(resumeDevice.run(request({ uid: first.uid, resume: first.resume }))).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(resumeDevice.run(request({ uid: second.uid, resume: second.resume }))).resolves.toEqual({ token: 'resumed-token' });
  await revokeDeviceEnrollment(db);
  await expect(resumeDevice.run(request({ uid: second.uid, resume: second.resume }))).rejects.toMatchObject({ code: 'permission-denied' });
});
