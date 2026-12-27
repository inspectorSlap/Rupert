/**
 * The kiosk's session, kept for good once a parent has entered a setup code.
 *
 * Client session recovery only; the server and rules remain the authorization boundary. The rule here
 * is that only the server saying "this is not the enrolled kiosk" (an operator revoke, or a newer
 * enrollment) ever returns the kiosk to setup. Everything else (no network, a cold or deploying function,
 * a token that cannot refresh yet) is treated as offline: the app stays up on what it has and the gate
 * retries on its own.
 *
 * Two things keep a session: Firebase Auth's own persistence in the Chromium profile, and a resume secret
 * the server issued at enrollment (localStorage, same profile). Firebase drops a stored session when a
 * start-up refresh fails with anything but a network error; the resume secret gets a new one from
 * `resumeDevice` without a code.
 */
import { NOT_ENROLLED_DETAILS } from '../../../functions/src/lib/device-marker';

export class EnrollmentRequired extends Error {
  constructor() { super('This kiosk needs an enrollment code from a parent.'); }
}

/**
 * Otto's own function says this session is not the enrolled kiosk (revoked, replaced, or not a kiosk).
 * Only its structured marker counts: the Firebase SDK turns any bare HTTP 403 (a Cloud Run invoker
 * binding after a deploy, a proxy) into `permission-denied` too, and that must never cost the
 * enrollment. Anything without the marker is treated as offline and retried.
 */
export function isNotEnrolled(error: unknown): boolean {
  const e = error as { code?: string; details?: { reason?: unknown } } | null;
  return e?.code === 'functions/permission-denied' && e.details?.reason === NOT_ENROLLED_DETAILS.reason;
}

/** Firebase can no longer refresh this session; a resume may still get a new one. */
export function isSessionDead(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return ['auth/user-disabled', 'auth/user-token-expired', 'auth/invalid-user-token', 'auth/user-not-found']
    .includes(code ?? '');
}

/** Backoff for the gate's automatic re-checks: 2 s doubling to a minute, with jitter. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(60_000, 2_000 * 2 ** Math.max(0, Math.min(attempt, 10)));
  return Math.round(base * (0.8 + 0.4 * random()));
}

/**
 * Setup codes: 12 Crockford base-32 symbols, shown XXXX-XXXX-XXXX (functions/src/lib/device-enrollment.ts).
 * Typed case, spaces and dashes don't matter; I and L read as 1, O as 0.
 */
export const SETUP_CODE_LENGTH = 12;
export function normalizeSetupCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
}
export function isSetupCode(input: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(normalizeSetupCode(input));
}
/** What the field shows: the symbols typed so far, grouped in fours. */
export function displaySetupCode(input: string): string {
  return normalizeSetupCode(input).slice(0, SETUP_CODE_LENGTH).replace(/(.{4})(?=.)/g, '$1-');
}

export interface ResumeRecord { uid: string; resume: string }

export interface EnrollmentPort {
  ready(): Promise<void>;
  uid(): string | null;
  /** The cached token's device claim (refreshes it if expired, which needs the network). */
  isDevice(): Promise<boolean>;
  /** A server round trip that only the enrolled kiosk passes (the heartbeat). */
  verify(): Promise<void>;
  persist(): Promise<void>;
  redeem(code: string): Promise<{ token: string; uid: string; resume: string }>;
  resume(record: ResumeRecord): Promise<string>;
  signIn(token: string): Promise<void>;
  signOut(): Promise<void>;
  loadResume(): ResumeRecord | null;
  saveResume(record: ResumeRecord): void;
  clearResume(): void;
  signInDev?: () => Promise<void>;
}

/** `verified`: the server confirmed this kiosk. `offline`: kept as it is; check again later. */
export type SessionStatus = 'verified' | 'offline';

export function createEnrollmentSession(port: EnrollmentPort) {
  let checkedUid: string | null = null;
  let restoring: Promise<SessionStatus> | undefined;
  let enrolling: Promise<void> | undefined;

  /** The server said `uid` is not the enrolled kiosk: forget it (never a newer enrollment's record). */
  async function unenrolled(uid: string): Promise<never> {
    if (port.loadResume()?.uid === uid) port.clearResume();
    if (checkedUid === uid) checkedUid = null;
    if (port.uid() === uid) await port.signOut();
    throw new EnrollmentRequired();
  }

  /** No Firebase session: get one from the resume secret, if the kiosk has one. */
  async function resumeSession(): Promise<SessionStatus | null> {
    const record = port.loadResume();
    if (!record) throw new EnrollmentRequired();
    let token: string;
    try {
      token = await port.resume(record);
    } catch (error) {
      if (isNotEnrolled(error)) return unenrolled(record.uid);
      return 'offline';
    }
    try {
      await port.signIn(token);
    } catch (error) {
      if (isSessionDead(error)) return unenrolled(record.uid);
      return 'offline';
    }
    return null;
  }

  async function restore(): Promise<SessionStatus> {
    await port.ready();
    if (!port.uid() && port.signInDev) await port.signInDev();
    // Two passes at most: a dead Firebase session is dropped, then resumed from the secret.
    for (let pass = 0; pass < 2; pass++) {
      if (!port.uid()) {
        const status = await resumeSession();
        if (status) return status;
      }
      const uid = port.uid();
      if (!uid) throw new EnrollmentRequired();
      if (checkedUid === uid) return 'verified';
      try {
        if (!await port.isDevice()) {
          // Signed in, but not as a kiosk: drop it and resume (or ask for a code).
          await port.signOut();
          continue;
        }
        await port.verify();
      } catch (error) {
        if (isNotEnrolled(error)) return unenrolled(uid);
        if (isSessionDead(error)) {
          if (port.uid() === uid) await port.signOut();
          continue;
        }
        // Offline, a cold or deploying function, a refresh that could not reach Google: keep everything.
        return 'offline';
      }
      if (port.uid() !== uid) continue;
      checkedUid = uid;
      return 'verified';
    }
    throw new EnrollmentRequired();
  }

  /** Restore the persisted session; never requests an enrollment by itself. */
  function ensureSignedIn(): Promise<SessionStatus> {
    if (!restoring) {
      const attempt: Promise<SessionStatus> = restore().finally(() => {
        if (restoring === attempt) restoring = undefined;
      });
      restoring = attempt;
    }
    return restoring;
  }

  function enroll(code: string): Promise<void> {
    if (enrolling) return enrolling;
    enrolling = (async () => {
      if (!isSetupCode(code)) throw new EnrollmentRequired();
      // Check browser persistence BEFORE consuming a one-use enrollment.
      await port.persist();
      const result = await port.redeem(normalizeSetupCode(code));
      if (typeof result?.token !== 'string' || !result.token) throw new Error('Enrollment did not return a session.');
      if (typeof result.uid === 'string' && typeof result.resume === 'string') {
        port.saveResume({ uid: result.uid, resume: result.resume });
      }
      // A restore already in flight was for the old session; the new one is checked on its own.
      checkedUid = null;
      restoring = undefined;
      await port.signIn(result.token);
      await ensureSignedIn();
    })().finally(() => { enrolling = undefined; });
    return enrolling;
  }

  /**
   * A server call failed while the app runs (the heartbeat). Only "not the enrolled kiosk" un-enrolls;
   * a dead session is dropped locally so the gate resumes it; anything else waits for the next beat.
   */
  async function reportFailure(uid: string | null, error: unknown): Promise<void> {
    if (!uid || port.uid() !== uid) return;
    if (isNotEnrolled(error)) {
      await unenrolled(uid).catch(() => {});
      return;
    }
    checkedUid = null;
    if (isSessionDead(error)) await port.signOut();
  }

  return { ensureSignedIn, enroll, reportFailure };
}
