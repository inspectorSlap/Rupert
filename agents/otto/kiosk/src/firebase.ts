import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import {
  browserLocalPersistence,
  setPersistence,
  signOut,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  signInWithCustomToken,
  signInWithEmailAndPassword,
} from 'firebase/auth';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { installation } from './installation';
import { heartbeatPayload, startHeartbeat } from './lib/heartbeat';
import { loadedBundle } from './lib/softReload';
import { createEnrollmentSession, type ResumeRecord } from './lib/enrollment';

const DEV = import.meta.env.DEV;

// Dev talks to the local emulator suite, on its default ports. `npm run local` names its own.
const config: FirebaseOptions = DEV
  ? { apiKey: 'demo-otto', projectId: 'demo-otto', authDomain: 'demo-otto.firebaseapp.com' }
  : installation.web;
const emulators = DEV ? { firestore: 8080, auth: 9099, functions: 5001 } : installation.emulators;

export const app = initializeApp(config);
export const db = getFirestore(app);
export const auth = getAuth(app);
export const functions = getFunctions(app, 'us-central1');

if (emulators) {
  connectFirestoreEmulator(db, '127.0.0.1', emulators.firestore);
  connectAuthEmulator(auth, `http://127.0.0.1:${emulators.auth}`, { disableWarnings: true });
  connectFunctionsEmulator(functions, '127.0.0.1', emulators.functions);
}

const RESUME_KEY = 'otto.kiosk.resume';

const session = createEnrollmentSession({
  ready: () => auth.authStateReady(),
  uid: () => auth.currentUser?.uid ?? null,
  isDevice: async () => (await auth.currentUser?.getIdTokenResult())?.claims.device === 'otto-kiosk',
  verify: async () => { await httpsCallable(functions, 'heartbeat')(heartbeatPayload({
    bundle: loadedBundle(), uptimeMs: performance.now(), userAgent: navigator.userAgent,
  })); },
  persist: () => setPersistence(auth, browserLocalPersistence),
  redeem: async (code) => {
    const result = await httpsCallable<{ code: string }, { token: string; uid: string; resume: string }>(
      functions, 'provisionDevice')({ code });
    return result.data;
  },
  resume: async (record) => {
    const result = await httpsCallable<ResumeRecord, { token: string }>(functions, 'resumeDevice')(record);
    return result.data.token;
  },
  signIn: async (token) => { await signInWithCustomToken(auth, token); },
  signOut: () => signOut(auth),
  loadResume: () => {
    try {
      const value = JSON.parse(localStorage.getItem(RESUME_KEY) ?? 'null') as Partial<ResumeRecord> | null;
      return typeof value?.uid === 'string' && typeof value.resume === 'string' ? { uid: value.uid, resume: value.resume } : null;
    } catch { return null; }
  },
  saveResume: (record) => { try { localStorage.setItem(RESUME_KEY, JSON.stringify(record)); } catch { /* Firebase's own persistence still holds the session */ } },
  clearResume: () => { try { localStorage.removeItem(RESUME_KEY); } catch { /* nothing to clear */ } },
  ...(DEV ? { signInDev: async () => {
    await signInWithEmailAndPassword(auth, 'device@otto.local', 'otto-dev-device');
  } } : {}),
});

/** Restore the persisted session (or resume it); never request an enrollment automatically. */
export const ensureSignedIn = session.ensureSignedIn;
export const enrollKiosk = session.enroll;

/**
 * Check in with the `heartbeat` callable while the kiosk runs (interval and why: lib/heartbeat.ts). It is what
 * `deviceState/kiosk.lastHeartbeat` and Otto's status report read to call the kiosk alive. Until the device is
 * signed in there is nothing to send; the next tick tries again. A failed beat un-enrolls the kiosk only when
 * the server says it is no longer the enrolled kiosk (lib/enrollment.ts `reportFailure`).
 */
export function startKioskHeartbeat(): () => void {
  const bundle = loadedBundle();
  return startHeartbeat(async () => {
    if (!auth.currentUser) return;
    const uid = auth.currentUser.uid;
    try {
      await httpsCallable(functions, 'heartbeat')(
        heartbeatPayload({ bundle, uptimeMs: performance.now(), userAgent: navigator.userAgent }),
      );
    } catch (error) {
      await session.reportFailure(uid, error);
      throw error;
    }
  });
}

export { onAuthStateChanged };
