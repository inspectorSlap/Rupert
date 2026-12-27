import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { auth, enrollKiosk, ensureSignedIn, onAuthStateChanged } from '../firebase';
import {
  EnrollmentRequired, SETUP_CODE_LENGTH, displaySetupCode, isSetupCode, normalizeSetupCode, retryDelayMs,
} from '../lib/enrollment';
import { OnscreenKeyboard } from './OnscreenKeyboard';
import './device-enrollment.css';

type GateState = 'checking' | 'ready' | 'connecting' | 'enroll';

/**
 * Mounts the app once the kiosk has a session, and asks for a setup code only when the server says this
 * kiosk is not enrolled (lib/enrollment.ts). Offline, the app stays up and the gate re-checks by itself
 * with backoff, and at once when the browser comes back online. Nothing here can un-enroll the kiosk:
 * re-enrolling is the operator's `reissue` command (functions/src/scripts/device-enrollment.ts).
 */
export function DeviceEnrollmentGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('checking');
  const [uid, setUid] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const generation = useRef(0);
  const attempt = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function cancelRetry() {
    if (retry.current !== undefined) clearTimeout(retry.current);
    retry.current = undefined;
  }

  async function check() {
    const current = ++generation.current;
    cancelRetry();
    try {
      const status = await ensureSignedIn();
      if (current !== generation.current) return;
      const signedIn = auth.currentUser?.uid ?? null;
      setUid(signedIn);
      if (status === 'verified') {
        attempt.current = 0;
        setState('ready');
        setMessage('');
        return;
      }
      // Offline: keep the app up if there is a session to run it on; check again by itself.
      setState(signedIn ? 'ready' : 'connecting');
      retry.current = setTimeout(() => { void check(); }, retryDelayMs(attempt.current++));
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof EnrollmentRequired) {
        setUid(null);
        setState('enroll');
        return;
      }
      setState(auth.currentUser ? 'ready' : 'connecting');
      retry.current = setTimeout(() => { void check(); }, retryDelayMs(attempt.current++));
    }
  }

  useEffect(() => {
    const off = onAuthStateChanged(auth, () => { void check(); });
    const online = () => { attempt.current = 0; void check(); };
    window.addEventListener('online', online);
    return () => {
      generation.current++;
      cancelRetry();
      off();
      window.removeEventListener('online', online);
    };
  }, []);

  async function submit() {
    if (busy || !isSetupCode(code)) return;
    setBusy(true);
    setMessage('');
    try {
      await enrollKiosk(normalizeSetupCode(code));
      setCode('');
      await check();
    } catch (error) {
      setState('enroll');
      // Too many wrong tries from this kiosk: the code may still be good, so don't ask for a new one.
      setMessage((error as { code?: string } | null)?.code === 'functions/resource-exhausted'
        ? 'Too many tries. Wait a bit, then enter the code again.'
        : 'That code didn’t work. Check it, or ask for a new one.');
    } finally {
      setBusy(false);
    }
  }

  // A new identity remounts the app, so its listeners subscribe under the session that can read.
  if (state === 'ready') return <Fragment key={uid ?? 'none'}>{children}</Fragment>;
  return <main className="device-enrollment">
    <section aria-labelledby="enrollment-title">
      <h1 id="enrollment-title">{state === 'enroll' ? 'Set up this Otto kiosk' : 'Connecting to Otto…'}</h1>
      {state === 'connecting' && <p>Waiting for the network. Otto keeps trying by itself.</p>}
      {state === 'enroll' && <>
        <p>A parent types the setup code here once. It works once and expires after 30 minutes.</p>
        <label htmlFor="enrollment-code">Setup code</label>
        <output id="enrollment-code" className="device-enrollment-code" aria-live="polite">
          {displaySetupCode(code) || 'XXXX-XXXX-XXXX'}
        </output>
        <OnscreenKeyboard
          onInsert={(ch) => {
            if (/[\s-]/.test(ch)) return;
            setCode((c) => (normalizeSetupCode(c).length < SETUP_CODE_LENGTH ? normalizeSetupCode(c + ch) : c));
          }}
          onBackspace={() => setCode((c) => normalizeSetupCode(c).slice(0, -1))}
          onSubmit={() => { void submit(); }}
          submitLabel={busy ? 'Setting up…' : 'Set up'}
          submitDisabled={busy || !isSetupCode(code)}
        />
      </>}
      <p role="status" aria-live="polite">{message}</p>
    </section>
  </main>;
}
