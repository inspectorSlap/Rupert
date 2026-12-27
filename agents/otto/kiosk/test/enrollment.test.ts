import { beforeEach, expect, it, vi } from 'vitest';
import {
  createEnrollmentSession, displaySetupCode, EnrollmentRequired, isSetupCode, normalizeSetupCode, retryDelayMs,
  type ResumeRecord,
} from '../src/lib/enrollment';

const code = 'ABCD-EFGH-JK12';
let uid: string | null;
let saved: ResumeRecord | null;
const network = { code: 'auth/network-request-failed' };
const notEnrolled = { code: 'functions/permission-denied', details: { reason: 'otto-device-not-enrolled' } };
const port = {
  ready: vi.fn(async () => {}), uid: () => uid, isDevice: vi.fn(async () => true),
  verify: vi.fn(async () => {}), persist: vi.fn(async () => {}),
  redeem: vi.fn(async () => ({ token: 'custom-token', uid: 'new-kiosk', resume: 'secret' })),
  resume: vi.fn(async () => 'resumed-token'),
  signIn: vi.fn(async () => { uid = 'new-kiosk'; }), signOut: vi.fn(async () => { uid = null; }),
  loadResume: vi.fn(() => saved), saveResume: vi.fn((r: ResumeRecord) => { saved = r; }),
  clearResume: vi.fn(() => { saved = null; }),
};
beforeEach(() => {
  vi.resetAllMocks(); uid = null; saved = null;
  port.ready.mockResolvedValue(undefined);
  port.isDevice.mockResolvedValue(true);
  port.redeem.mockResolvedValue({ token: 'custom-token', uid: 'new-kiosk', resume: 'secret' });
  port.resume.mockResolvedValue('resumed-token');
  port.signIn.mockImplementation(async () => { uid = 'new-kiosk'; });
  port.signOut.mockImplementation(async () => { uid = null; });
  port.loadResume.mockImplementation(() => saved);
  port.saveResume.mockImplementation((r: ResumeRecord) => { saved = r; });
  port.clearResume.mockImplementation(() => { saved = null; });
});

it('a public client cannot provision itself on first boot', async () => {
  await expect(createEnrollmentSession(port).ensureSignedIn()).rejects.toBeInstanceOf(EnrollmentRequired);
  expect(port.redeem).not.toHaveBeenCalled(); expect(port.resume).not.toHaveBeenCalled();
});

it('waits for persistence restoration and validates a restart without consuming another code', async () => {
  port.ready.mockImplementation(async () => { uid = 'persisted'; });
  const session = createEnrollmentSession(port);
  await expect(Promise.all([session.ensureSignedIn(), session.ensureSignedIn()])).resolves.toEqual(['verified', 'verified']);
  expect(port.verify).toHaveBeenCalledOnce(); expect(port.redeem).not.toHaveBeenCalled();
});

it('enrolls once from a typed code, persisting first and keeping the resume secret', async () => {
  const session = createEnrollmentSession(port);
  await Promise.all([session.enroll('abcd efgh jkl2'), session.enroll('abcd efgh jkl2')]);
  expect(port.redeem).toHaveBeenCalledExactlyOnceWith('ABCDEFGHJK12');
  expect(port.signIn).toHaveBeenCalledOnce();
  expect(port.persist.mock.invocationCallOrder[0]).toBeLessThan(port.redeem.mock.invocationCallOrder[0]);
  expect(saved).toEqual({ uid: 'new-kiosk', resume: 'secret' });
});

it('does not consume a code when persistence cannot be enabled, or when it is not a code', async () => {
  port.persist.mockRejectedValue(new Error('storage blocked'));
  await expect(createEnrollmentSession(port).enroll(code)).rejects.toThrow();
  await expect(createEnrollmentSession(port).enroll('too-short')).rejects.toBeInstanceOf(EnrollmentRequired);
  expect(port.redeem).not.toHaveBeenCalled();
});

it('only the server saying "not enrolled" returns the kiosk to setup, and it forgets the resume secret', async () => {
  uid = 'revoked'; saved = { uid: 'revoked', resume: 'secret' };
  port.verify.mockRejectedValue(notEnrolled);
  await expect(createEnrollmentSession(port).ensureSignedIn()).rejects.toBeInstanceOf(EnrollmentRequired);
  expect(port.signOut).toHaveBeenCalledOnce(); expect(saved).toBeNull(); expect(port.redeem).not.toHaveBeenCalled();
});

it.each([
  ['a network error refreshing the token (isDevice)', () => port.isDevice.mockRejectedValue(network)],
  ['an unreachable heartbeat', () => port.verify.mockRejectedValue({ code: 'functions/unavailable' })],
  ['a deploying or cold function', () => port.verify.mockRejectedValue({ code: 'functions/internal' })],
  ['a request sent without a token', () => port.verify.mockRejectedValue({ code: 'functions/unauthenticated' })],
  ['a timeout', () => port.verify.mockRejectedValue({ code: 'functions/deadline-exceeded' })],
  // A bare 403 (a Cloud Run invoker binding, a proxy) is not Otto saying "not enrolled".
  ['a bare permission-denied', () => port.verify.mockRejectedValue({ code: 'functions/permission-denied' })],
])('keeps the session and reports offline on %s', async (_name, fail) => {
  uid = 'persisted'; saved = { uid: 'persisted', resume: 'secret' }; fail();
  await expect(createEnrollmentSession(port).ensureSignedIn()).resolves.toBe('offline');
  expect(port.signOut).not.toHaveBeenCalled(); expect(saved).not.toBeNull();
});

it('a later check after an offline one verifies by itself', async () => {
  uid = 'persisted';
  port.isDevice.mockRejectedValueOnce(network);
  const session = createEnrollmentSession(port);
  await expect(session.ensureSignedIn()).resolves.toBe('offline');
  await expect(session.ensureSignedIn()).resolves.toBe('verified');
});

it('resumes a session Firebase dropped at start-up, without a code', async () => {
  saved = { uid: 'kiosk', resume: 'secret' };
  port.signIn.mockImplementation(async () => { uid = 'kiosk'; });
  await expect(createEnrollmentSession(port).ensureSignedIn()).resolves.toBe('verified');
  expect(port.resume).toHaveBeenCalledWith({ uid: 'kiosk', resume: 'secret' });
  expect(port.signIn).toHaveBeenCalledWith('resumed-token'); expect(port.redeem).not.toHaveBeenCalled();
});

it('replaces a session that can no longer refresh with a resumed one', async () => {
  uid = 'kiosk'; saved = { uid: 'kiosk', resume: 'secret' };
  port.isDevice.mockRejectedValueOnce({ code: 'auth/user-token-expired' });
  port.signIn.mockImplementation(async () => { uid = 'kiosk'; });
  await expect(createEnrollmentSession(port).ensureSignedIn()).resolves.toBe('verified');
  expect(port.signOut).toHaveBeenCalledOnce(); expect(port.resume).toHaveBeenCalledOnce();
});

it('keeps the resume secret when the resume call gets a bare 403', async () => {
  saved = { uid: 'kiosk', resume: 'secret' };
  port.resume.mockRejectedValue({ code: 'functions/permission-denied' });
  await expect(createEnrollmentSession(port).ensureSignedIn()).resolves.toBe('offline');
  expect(saved).not.toBeNull();
});

it('waits offline, not at setup, when a resume cannot reach the server', async () => {
  saved = { uid: 'kiosk', resume: 'secret' };
  port.resume.mockRejectedValue({ code: 'functions/unavailable' });
  await expect(createEnrollmentSession(port).ensureSignedIn()).resolves.toBe('offline');
  expect(saved).not.toBeNull();
});

it('asks for a code when the resume is refused', async () => {
  saved = { uid: 'kiosk', resume: 'secret' };
  port.resume.mockRejectedValue(notEnrolled);
  await expect(createEnrollmentSession(port).ensureSignedIn()).rejects.toBeInstanceOf(EnrollmentRequired);
  expect(saved).toBeNull();
});

it('a heartbeat failure un-enrolls only on "not enrolled", and never a newer identity', async () => {
  const session = createEnrollmentSession(port);
  uid = 'kiosk'; saved = { uid: 'kiosk', resume: 'secret' };
  await session.reportFailure('kiosk', { code: 'functions/unavailable' });
  await session.reportFailure('kiosk', { code: 'functions/unauthenticated' });
  expect(port.signOut).not.toHaveBeenCalled();
  await session.reportFailure('old-kiosk', notEnrolled);
  expect(port.signOut).not.toHaveBeenCalled(); expect(saved).not.toBeNull();
  await session.reportFailure('kiosk', notEnrolled);
  expect(port.signOut).toHaveBeenCalledOnce(); expect(saved).toBeNull();
});

it('rejects a persisted account without the device claim', async () => {
  uid = 'ordinary-user'; port.isDevice.mockResolvedValue(false);
  await expect(createEnrollmentSession(port).ensureSignedIn()).rejects.toBeInstanceOf(EnrollmentRequired);
  expect(port.verify).not.toHaveBeenCalled(); expect(port.signOut).toHaveBeenCalledOnce();
});

it('verifies a replacement identity on its own, not from the old verification', async () => {
  uid = 'old'; port.verify.mockImplementationOnce(async () => { uid = 'new'; });
  await expect(createEnrollmentSession(port).ensureSignedIn()).resolves.toBe('verified');
  expect(port.verify).toHaveBeenCalledTimes(2);
});

it('allows a fresh enrollment attempt after an expired or uncertain attempt', async () => {
  const session = createEnrollmentSession(port);
  port.redeem.mockRejectedValueOnce(new Error('expired'));
  await expect(session.enroll(code)).rejects.toThrow('expired');
  await session.enroll('ZZZZ-ZZZZ-ZZZZ');
  expect(port.redeem).toHaveBeenCalledTimes(2); expect(port.signIn).toHaveBeenCalledOnce();
});

it('verifies a newly enrolled UID independently of an old in-flight restore, which cannot clear it', async () => {
  uid = 'old-kiosk'; saved = { uid: 'old-kiosk', resume: 'old' };
  let finishOld!: (error?: unknown) => void;
  port.verify.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finishOld = (error) => (error ? reject(error) : resolve());
  }));
  const session = createEnrollmentSession(port);
  const old = session.ensureSignedIn();
  const rejectedOld = expect(old).rejects.toBeInstanceOf(EnrollmentRequired);
  await vi.waitFor(() => expect(port.verify).toHaveBeenCalledOnce());
  port.signIn.mockImplementation(async () => {
    uid = 'new-kiosk';
    // Firebase's auth listener starts validation before signIn resolves.
    await session.ensureSignedIn();
  });
  await session.enroll(code);
  expect(port.verify).toHaveBeenCalledTimes(2);
  finishOld(notEnrolled);
  await rejectedOld;
  await expect(session.ensureSignedIn()).resolves.toBe('verified');
  expect(port.signOut).not.toHaveBeenCalled();
  expect(uid).toBe('new-kiosk'); expect(saved).toEqual({ uid: 'new-kiosk', resume: 'secret' });
});

it('reads a setup code the way a person types it', () => {
  expect(normalizeSetupCode('abcd-efgh jkl0')).toBe('ABCDEFGHJK10');
  expect(normalizeSetupCode('oOiI')).toBe('0011');
  expect(isSetupCode('abcd-efgh-jkl0')).toBe(true);
  expect(isSetupCode('ABCD-EFGH-JKU0')).toBe(false);
  expect(isSetupCode('ABCD-EFGH-JK')).toBe(false);
  expect(displaySetupCode('abcdefghj')).toBe('ABCD-EFGH-J');
  expect(displaySetupCode('ABCDEFGHJK12')).toBe('ABCD-EFGH-JK12');
});

it('backs off from 2 s to a minute', () => {
  expect([0, 1, 2, 5, 9].map((n) => retryDelayMs(n, () => 0.5))).toEqual([2_000, 4_000, 8_000, 60_000, 60_000]);
  expect(retryDelayMs(0, () => 0)).toBe(1_600);
});
