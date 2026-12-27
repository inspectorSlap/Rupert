import { useEffect, useReducer, useRef, useState } from 'react';
import { testAlarm, watchAlarmTest, type AlarmTestPointer, type AlarmTestReceipt } from '../store/alarm';
import { TEST_RING_MS } from './wakePhase';

export interface TestSession {
  sessionId: string;
  phase: 'starting' | 'running' | 'ending';
  ringAt?: number;
}

export function loadTestSession(storage: Pick<Storage, 'getItem'>, key: string): TestSession | null {
  try {
    const saved = JSON.parse(storage.getItem(key) ?? 'null');
    return typeof saved?.sessionId === 'string' ? { sessionId: saved.sessionId, phase: 'ending' } : null;
  } catch {
    return null;
  }
}

export function applyStartReceipt(current: TestSession | null | undefined, receipt: AlarmTestReceipt): TestSession | null {
  if (current?.sessionId !== receipt.sessionId) return null;
  // Already playing from the server's running pointer: a running receipt changes nothing, and a test
  // the server ended early stops here too.
  if (current.phase === 'running') return receipt.phase === 'running' ? null : { ...current, phase: 'ending' };
  if (current.phase !== 'starting') return null;
  if (receipt.phase !== 'running' || !receipt.ringAt) return { ...current, phase: 'ending' };
  return { ...current, phase: 'running', ringAt: receipt.ringAt };
}

/** The server's pointer says this starting session is running: play its sunrise now. */
export function applyRunningPointer(current: TestSession | null | undefined, pointer: AlarmTestPointer | null): TestSession | null {
  if (!current || current.phase !== 'starting' || !pointer || pointer.sessionId !== current.sessionId) return null;
  if (pointer.phase !== 'running' || !pointer.ringAt) return null;
  return { ...current, phase: 'running', ringAt: pointer.ringAt };
}

const testStorage = { getItem: (key: string) => window.localStorage.getItem(key) };

export function useAlarmTest(owner: string | null, realAlarmActive: boolean, now: number, retry: number) {
  const key = owner && `otto.alarm.test.${owner}`;
  const [, renderSaved] = useReducer((count: number) => count + 1, 0);
  const [error, setError] = useState('');
  const endFlight = useRef<string | null>(null);
  const sessions = useRef(new Map<string, TestSession | null>());
  if (key && !sessions.current.has(key)) sessions.current.set(key, loadTestSession(testStorage, key));
  const session = key ? sessions.current.get(key) : null;

  // The start call returns only after the whole test; the server's running pointer starts playback.
  useEffect(() => {
    if (!key) return;
    return watchAlarmTest((pointer) => {
      const updated = applyRunningPointer(sessions.current.get(key), pointer);
      if (!updated) return;
      sessions.current.set(key, updated);
      renderSaved();
    });
  }, [key]);

  useEffect(() => {
    if (!key || !owner || !session) return;
    if (session.phase !== 'ending') {
      if (!realAlarmActive && !(session.ringAt && now >= session.ringAt + TEST_RING_MS)) return;
      sessions.current.set(key, { ...session, phase: 'ending' });
      renderSaved();
      return;
    }
    if (!navigator.onLine || endFlight.current) return;
    endFlight.current = session.sessionId;
    void testAlarm('end', session.sessionId, owner).then((receipt) => {
      if (receipt.phase !== 'restored' && receipt.phase !== 'cancelled') return;
      if (loadTestSession(testStorage, key)?.sessionId === session.sessionId) localStorage.removeItem(key);
      sessions.current.set(key, null);
      renderSaved();
    }).catch(() => {
      // Keep the test ID for the next connection/tick.
    }).finally(() => { endFlight.current = null; });
  }, [key, owner, session, realAlarmActive, now, retry]);

  return {
    ringAt: session?.phase === 'running' ? session.ringAt : undefined,
    testStatus: session?.phase === 'starting' ? 'Starting alarm test…'
      : session?.phase === 'ending' ? 'Ending alarm test. Waiting for the server.'
      : session?.phase === 'running' ? 'Alarm test running.' : '',
    testError: error,
    canEndTest: session?.phase === 'starting' || session?.phase === 'running',
    endTest() {
      if (!key || !session) return;
      // The ID survives even if the kiosk closes before the server receives this end.
      sessions.current.set(key, { ...session, phase: 'ending' });
      renderSaved();
    },
    startTest() {
      if (!key || !owner || sessions.current.get(key) || realAlarmActive) return;
      let sessionId: string;
      try {
        sessionId = crypto.randomUUID();
        localStorage.setItem(key, JSON.stringify({ sessionId }));
      } catch {
        setError('Alarm test could not be saved on this kiosk.');
        return;
      }
      setError('');
      sessions.current.set(key, { sessionId, phase: 'starting' });
      renderSaved();
      void testAlarm('start', sessionId, owner).then((receipt) => {
        const updated = applyStartReceipt(sessions.current.get(key), receipt);
        if (!updated) return;
        if (updated.phase === 'ending') setError('Alarm test did not start.');
        sessions.current.set(key, updated);
        renderSaved();
      }).catch(() => {
        const current = sessions.current.get(key);
        if (current?.sessionId !== sessionId || current.phase !== 'starting') return;
        setError('Alarm test could not be confirmed.');
        sessions.current.set(key, { sessionId, phase: 'ending' });
        renderSaved();
      });
    },
  };
}
