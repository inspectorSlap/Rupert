import { useEffect, useReducer, useRef, useState } from 'react';
import { alarmAction, type AlarmTap, type AlarmView } from '../store/alarm';
import { DEFAULT_TRACK, SUNRISE_BED, play, playSunrise, preload, trackById, type Voice } from './alarmAudio';
import { TEST_SUNRISE_MS, sunriseLevel, testView, wakePhase } from './wakePhase';
import { auth, onAuthStateChanged } from '../firebase';
import { useAlarmTest } from './alarmTestSession';
import { activeAlarmTaps, alarmTapPayload, effectiveAlarmTaps, loadAlarmTaps, localAlarmTaps, makeAlarmTap, mergeAlarmTaps, retryableAlarmTap, saveAlarmTaps, tapOccurrence, type SavedAlarmTap } from './alarmTaps';

const tapStorage = { getItem: (key: string) => window.localStorage.getItem(key) };

function isDefiniteTapRejection(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === 'functions/failed-precondition' || code === 'functions/invalid-argument';
}

/**
 * The kiosk side of the wake-up alarm. The server decided WHEN (alarm/current.plan); the kiosk
 * renders that plan against its clock — sunrise music, then WAKE UP — and records the taps.
 * Taps apply locally at once (so SNOOZE / I'M UP work with no Wi-Fi) and are sent to the server,
 * which dims the lights and keeps the ring state for everyone.
 */

export function useWakeAlarm(serverView: AlarmView | null, now: number) {
  const [owner, setOwner] = useState(() => auth.currentUser?.uid ?? null);
  useEffect(() => onAuthStateChanged(auth, (user) => setOwner(user?.uid ?? null)), []);
  const [retry, retryNow] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    window.addEventListener('online', retryNow);
    return () => window.removeEventListener('online', retryNow);
  }, []);
  const tapKey = owner && `otto.alarm.taps.${owner}`;
  const [error, setError] = useState('');
  const tapFlight = useRef<string | null>(null);
  // Taps held in memory too, so I'M UP and SNOOZE act at once even when they can't be saved or sent.
  const memoryTaps = useRef<SavedAlarmTap[]>([]);
  const saved = tapKey ? loadAlarmTaps(tapStorage, tapKey) : [];
  const taps = activeAlarmTaps(mergeAlarmTaps(saved, memoryTaps.current), now);
  const occurrenceId = serverView?.plan?.occurrenceId;
  const local = localAlarmTaps(taps, tapOccurrence(serverView?.plan));
  const realState = wakePhase(serverView, local, now);
  const serverPhase = wakePhase(serverView, null, now).phase;
  const realAlarmActive = serverPhase === 'sunrise' || serverPhase === 'ringing' || serverPhase === 'snoozed';
  const test = useAlarmTest(owner, realAlarmActive, now, retry);
  const playingTest = !!(test.ringAt && !realAlarmActive);
  const view = playingTest ? testView(serverView, test.ringAt! - TEST_SUNRISE_MS) : serverView;
  const state = playingTest ? wakePhase(view, null, now) : realState;

  useEffect(() => {
    if (!tapKey || !owner || !occurrenceId || !navigator.onLine || tapFlight.current) return;
    // Saved taps and memory-only ones (storage unavailable) are both sent, best-effort.
    const readTaps = () => {
      let saved: SavedAlarmTap[] = [];
      try { saved = loadAlarmTaps(tapStorage, tapKey); } catch { /* memory still has them */ }
      return mergeAlarmTaps(saved, memoryTaps.current);
    };
    const tap = retryableAlarmTap(readTaps(), occurrenceId, now);
    if (!tap) return;
    tapFlight.current = tap.operationId;
    let savedReceipt = false;
    function mark(outcome: 'accepted' | 'rejected', key: string, operationId: string) {
      // The outcome is recorded where the tap lives: in memory, and in storage if it was saved there.
      // Only a recorded outcome triggers the next send, so a failed write never re-sends back to back.
      let recorded = false;
      if (memoryTaps.current.some((item) => item.operationId === operationId)) {
        memoryTaps.current = memoryTaps.current.map((item) => item.operationId === operationId ? { ...item, outcome } : item);
        recorded = true;
      }
      try {
        const current = loadAlarmTaps(tapStorage, key);
        if (current.some((item) => item.operationId === operationId)) {
          saveAlarmTaps(localStorage, key, current.map((item) => item.operationId === operationId ? { ...item, outcome } : item));
          recorded = true;
        }
      } catch {
        recorded = false;
      }
      savedReceipt = recorded;
    }
    void alarmAction(alarmTapPayload(tap), owner).then(
      (applied) => mark(applied ? 'accepted' : 'rejected', tapKey, tap.operationId),
      (err: unknown) => isDefiniteTapRejection(err) ? mark('rejected', tapKey, tap.operationId) : undefined,
    ).catch(() => {
      // The durable pending copy still owns the local effect. Retry the same ID on a later tick.
    }).finally(() => {
      tapFlight.current = null;
      const queued = retryableAlarmTap(readTaps(), occurrenceId, Date.now());
      if (savedReceipt || (queued && queued.operationId !== tap.operationId)) retryNow();
    });
  }, [tapKey, owner, occurrenceId, now, retry]);

  function act(action: AlarmTap['action']) {
    if (playingTest) {
      test.endTest();
      return true;
    }
    // Re-read so an in-flight receipt or another page's tap is never overwritten by this render.
    const actedAt = Date.now();
    let persisted: SavedAlarmTap[] = [];
    try { if (tapKey) persisted = loadAlarmTaps(tapStorage, tapKey); } catch { /* memory still applies it */ }
    const current = activeAlarmTaps(mergeAlarmTaps(persisted, memoryTaps.current), actedAt);
    const next = makeAlarmTap(serverView, current, action, actedAt, crypto.randomUUID());
    if (!next) return false;
    // The local effect never depends on storage or the server: the alarm quiets at once.
    memoryTaps.current = [...activeAlarmTaps(memoryTaps.current, actedAt), next];
    let note = '';
    if (!occurrenceId) note = 'Alarm tap applied here; it reaches the server once the schedule refreshes.';
    else if (!tapKey) note = 'Alarm tap applied here; it could not be saved on this kiosk.';
    else {
      try {
        saveAlarmTaps(localStorage, tapKey, [...activeAlarmTaps(persisted, actedAt), next]);
      } catch {
        note = 'Alarm tap applied here; it could not be saved on this kiosk.';
      }
    }
    setError(note);
    retryNow();
    return true;
  }

  const bed = useRef<Voice | null>(null);
  const wake = useRef<Voice | null>(null);
  const volume = view?.config.volume ?? 70;
  const trackId = view?.config.wakeTrack ?? DEFAULT_TRACK;

  useEffect(() => {
    if (state.phase === 'sunrise') {
      const level = sunriseLevel(state.progress, volume);
      if (!bed.current) bed.current = playSunrise(0);
      bed.current.setVolume(level, 9); // the clock ticks every 10 s: one smooth ramp per tick
      return;
    }
    if (state.phase === 'ringing') {
      bed.current?.stop(6);
      bed.current = null;
      if (!wake.current) {
        wake.current = play(trackById(trackId), 0.05);
        wake.current.setVolume(volume / 100, 30);
      }
      return;
    }
    // idle / snoozed / done: quiet
    bed.current?.stop(2);
    bed.current = null;
    wake.current?.stop(state.phase === 'snoozed' ? 3 : 2);
    wake.current = null;
  }, [state.phase, state.progress, volume, trackId]);

  // Keep the sunrise bed and the next ring's song in memory (offline-safe), refreshed whenever the pick changes.
  const hasPlan = !!serverView?.plan;
  useEffect(() => {
    if (!hasPlan) return;
    void preload(SUNRISE_BED);
    void preload(trackById(trackId));
  }, [hasPlan, trackId]);

  useEffect(
    () => () => {
      bed.current?.stop(0.2);
      wake.current?.stop(0.2);
    },
    [],
  );

  const related = effectiveAlarmTaps(taps, tapOccurrence(serverView?.plan));
  const tapStatus = error || (related.some((tap) => tap.outcome === 'pending' && now < tap.expiresAt)
    ? 'Alarm tap saved on this kiosk. Waiting for the server.'
    : related.some((tap) => tap.outcome !== 'accepted')
      ? 'Alarm tap applied on this kiosk only.'
      : related.length ? 'Alarm tap confirmed by the server.' : '');
  return {
    ...state,
    ...test,
    plan: view?.plan ?? null,
    testing: playingTest,
    tapStatus,
    snooze: () => act('snooze'),
    up: () => act('up'),
  };
}
