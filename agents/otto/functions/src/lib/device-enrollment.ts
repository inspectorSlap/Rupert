import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';

/** How long an issued setup code stays redeemable: long enough to walk to the kiosk and type it. */
export const ENROLLMENT_TTL_MS = 30 * 60_000;
/**
 * Wrong codes one caller (by client address) may try per window. Wrong guesses never burn the code
 * itself, so nobody can keep the kiosk on its setup screen by spending the parent's code; 60 bits keep
 * guessing hopeless even from many addresses.
 */
export const ENROLLMENT_CALLER_FAILURES = 5;
export const ENROLLMENT_CALLER_WINDOW_MS = 30 * 60_000;

/**
 * Setup codes are 12 Crockford base-32 symbols (60 bits), shown as XXXX-XXXX-XXXX and typed on the
 * kiosk's own touch keyboard. At five wrong tries per address per half hour, a guess succeeds with odds
 * of about 4 in 10^18 per address. The alphabet has no I, L, O or U; typed ones are read
 * the Crockford way (I and L as 1, O as 0), and case, spaces and dashes are ignored.
 */
export const ENROLLMENT_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ENROLLMENT_CODE_LENGTH = 12;
const CODE_PATTERN = new RegExp(`^[${ENROLLMENT_CODE_ALPHABET}]{${ENROLLMENT_CODE_LENGTH}}$`);
const RESUME_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

export function deviceEnrollmentRef(db: Firestore) {
  return db.doc('deviceEnrollment/current');
}

/** The canonical code for what was typed, or null when it cannot be one. */
export function normalizeEnrollmentCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return CODE_PATTERN.test(code) ? code : null;
}

export function formatEnrollmentCode(code: string): string {
  return code.match(/.{1,4}/g)!.join('-');
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function matchesHash(value: string, stored: unknown): boolean {
  if (typeof stored !== 'string' || !HASH_PATTERN.test(stored)) return false;
  return timingSafeEqual(sha256(value), Buffer.from(stored, 'hex'));
}

/** Issue a one-use setup code. The kiosk already enrolled stays enrolled until a new one is activated. */
export async function issueDeviceEnrollment(db: Firestore, now = Date.now()): Promise<{ code: string; expiresAtMs: number }> {
  let code = '';
  for (let i = 0; i < ENROLLMENT_CODE_LENGTH; i++) code += ENROLLMENT_CODE_ALPHABET[randomInt(ENROLLMENT_CODE_ALPHABET.length)];
  const expiresAtMs = now + ENROLLMENT_TTL_MS;
  await deviceEnrollmentRef(db).set({
    codeHash: sha256(code).toString('hex'),
    expiresAtMs,
    pendingUid: null,
  }, { merge: true });
  return { code, expiresAtMs };
}

/** Un-enroll the kiosk: clears the active UID, its resume secret and any unused code. */
export async function revokeDeviceEnrollment(db: Firestore): Promise<void> {
  await deviceEnrollmentRef(db).set({ activeUid: null });
}

/**
 * Who is calling `provisionDevice`, for the per-caller limit: the client address, hashed.
 *
 * The address must be one the caller cannot choose. A 2nd-gen function runs on Cloud Run behind
 * Google's front end, which appends the connecting client's address as the LAST `X-Forwarded-For`
 * entry; anything before it was sent by the client and may be forged. Express's `req.ip` would read
 * the first entry when proxies are trusted, so it is used only when the header is missing.
 */
export function enrollmentCaller(raw: { headers?: Record<string, string | string[] | undefined>; ip?: string } | undefined): string {
  const header = raw?.headers?.['x-forwarded-for'];
  const entries = (Array.isArray(header) ? header.join(',') : header ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  return createHash('sha256').update(entries.at(-1) || raw?.ip || 'unknown').digest('hex');
}

const attemptsRef = (db: Firestore, caller: string) => db.collection('deviceEnrollmentAttempts').doc(caller);

/**
 * Consume a matching unexpired code and reserve a pending UID. A caller past its wrong-code limit gets
 * 'limited' without the code being checked; a wrong code counts against that caller only.
 */
export async function redeemDeviceEnrollment(db: Firestore, input: unknown, caller = 'unknown', now = Date.now()): Promise<string | null | 'limited'> {
  const code = normalizeEnrollmentCode(input);
  const ref = deviceEnrollmentRef(db);
  const attempts = attemptsRef(db, caller);
  const pendingUid = `otto-kiosk-${randomUUID()}`;
  return db.runTransaction(async (transaction) => {
    const tally = (await transaction.get(attempts)).data();
    const state = (await transaction.get(ref)).data();
    // A count belongs to the code it was made against: a new code (issue or reissue) starts clean,
    // so a child mashing wrong codes earlier never blocks a parent's correct new one.
    const codeKey = typeof state?.codeHash === 'string' ? state.codeHash : null;
    const fresh = typeof tally?.windowStartMs !== 'number' || now - tally.windowStartMs >= ENROLLMENT_CALLER_WINDOW_MS
      || (tally?.codeHash ?? null) !== codeKey;
    const failures = fresh ? 0 : Number(tally?.failures) || 0;
    if (failures >= ENROLLMENT_CALLER_FAILURES) return 'limited';
    const outstanding = typeof state?.expiresAtMs === 'number' && Number.isFinite(state.expiresAtMs)
      && state.expiresAtMs > now && typeof state.codeHash === 'string' && HASH_PATTERN.test(state.codeHash);
    if (!outstanding || !code || !matchesHash(code, state.codeHash)) {
      transaction.set(attempts, { windowStartMs: fresh ? now : tally!.windowStartMs, failures: failures + 1, codeHash: codeKey });
      return null;
    }
    // Keep the working kiosk (and its resume secret) until the new UID is activated.
    transaction.set(ref, {
      activeUid: state.activeUid ?? null,
      ...(typeof state.resumeHash === 'string' ? { resumeHash: state.resumeHash } : {}),
      pendingUid,
    });
    return pendingUid;
  });
}

/**
 * Make the pending UID the enrolled kiosk, with a fresh resume secret. Returns the secret (shown to the
 * kiosk once, stored here only as a hash), or null when the reservation is no longer current.
 */
export async function activateDeviceEnrollment(db: Firestore, uid: string): Promise<string | null> {
  const ref = deviceEnrollmentRef(db);
  const resume = randomBytes(32).toString('base64url');
  return db.runTransaction(async (transaction) => {
    if ((await transaction.get(ref)).data()?.pendingUid !== uid) return null;
    transaction.set(ref, { activeUid: uid, resumeHash: sha256(resume).toString('hex') });
    return resume;
  });
}

/**
 * Is this the enrolled kiosk presenting its resume secret? Lets the kiosk get a new session when its
 * Firebase session is lost (cleared storage, a refresh the SDK refused) without a parent's code.
 */
export async function verifyDeviceResume(db: Firestore, uid: unknown, resume: unknown): Promise<boolean> {
  if (typeof uid !== 'string' || !uid.startsWith('otto-kiosk-') || uid.length > 128) return false;
  if (typeof resume !== 'string' || !RESUME_PATTERN.test(resume)) return false;
  const state = (await deviceEnrollmentRef(db).get()).data();
  return state?.activeUid === uid && matchesHash(resume, state.resumeHash);
}

export async function isActiveDevice(db: Firestore, uid: string): Promise<boolean> {
  return (await deviceEnrollmentRef(db).get()).data()?.activeUid === uid;
}
