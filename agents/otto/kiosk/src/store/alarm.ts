import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, ensureSignedIn, functions, onAuthStateChanged } from '../firebase';
import { installation } from '../installation';
import { DEFAULT_TRACK } from '../lib/alarmAudio';

/**
 * The wake-up alarm as the server computed it (`alarm/current`, written only by setAlarm /
 * alarmAction / alarmTick). The SERVER decides when it rings (school day? delayed opening? a
 * one-off?) and hands the kiosk concrete instants; the kiosk plays the music and shows WAKE UP at
 * those instants. The last copy is kept in localStorage so a reload with no Wi-Fi still rings.
 */

export interface AlarmConfig {
  schoolTime: string;
  oneOffs: Record<string, string>;
  wakeTrack: string;
  volume: number;
}

export interface RingPlan {
  date: string;
  /** Older cached plans don't include a server-issued occurrence ID. */
  occurrenceId?: string;
  reason: 'school' | 'one-off';
  time: string;
  sunriseAt: number;
  ringAt: number;
  stopAt: number;
}

export interface AlarmView {
  config: AlarmConfig;
  cap: string;
  plan: RingPlan | null;
  snoozeUntil: number | null;
  up: boolean;
  tomorrow: { date: string; school: 'school' | 'no-school' | 'delayed' };
}

const CACHE_KEY = 'otto.alarm.v1';

function readView(d: Record<string, unknown> | undefined): AlarmView | null {
  if (!d || typeof d !== 'object' || !d.config) return null;
  const c = d.config as Partial<AlarmConfig>;
  const p = d.plan as RingPlan | null | undefined;
  return {
    config: {
      schoolTime: typeof c.schoolTime === 'string' ? c.schoolTime : installation.alarm.schoolTime,
      oneOffs: c.oneOffs && typeof c.oneOffs === 'object' ? c.oneOffs : {},
      wakeTrack: typeof c.wakeTrack === 'string' ? c.wakeTrack : DEFAULT_TRACK,
      volume: typeof c.volume === 'number' ? c.volume : 70,
    },
    cap: typeof d.cap === 'string' ? d.cap : installation.alarm.latestSchoolTime,
    plan: p && typeof p.ringAt === 'number' ? p : null,
    snoozeUntil: typeof d.snoozeUntil === 'number' ? d.snoozeUntil : null,
    up: d.up === true,
    tomorrow: (d.tomorrow as AlarmView['tomorrow']) ?? { date: '', school: 'no-school' },
  };
}

function loadCached(): AlarmView | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? readView(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function useAlarm(): AlarmView | null {
  const [view, setView] = useState<AlarmView | null>(() => loadCached());
  useEffect(() => {
    let unsub: (() => void) | undefined;
    ensureSignedIn().catch(() => {});
    const off = onAuthStateChanged(auth, (user) => {
      if (!user || unsub) return;
      unsub = onSnapshot(
        doc(db, 'alarm', 'current'),
        (snap) => {
          const d = snap.data();
          const v = readView(d);
          if (!v) return;
          setView(v);
          try {
            const rest = { ...(d as Record<string, unknown>) };
            delete rest.updatedAt; // a Firestore Timestamp; the kiosk never reads it
            localStorage.setItem(CACHE_KEY, JSON.stringify(rest));
          } catch {
            /* storage unavailable — the live listener still works */
          }
        },
        () => {
          /* keep the cached view: offline must still ring */
        },
      );
    });
    return () => {
      off();
      unsub?.();
    };
  }, []);
  return view;
}

export type SetAlarmInput =
  | { schoolTime: string }
  | { oneOff: { date: string; time: string | null } }
  | { wakeTrack: string }
  | { volume: number };

export async function setAlarm(input: SetAlarmInput): Promise<AlarmView | null> {
  await ensureSignedIn();
  const r = await httpsCallable(functions, 'setAlarm')(input);
  return readView(r.data as Record<string, unknown>);
}

export interface AlarmTap {
  operationId: string;
  occurrenceId: string;
  action: 'snooze' | 'up';
  actedAt: number;
}

export async function alarmAction(tap: AlarmTap, owner: string): Promise<boolean> {
  await ensureSignedIn();
  if (auth.currentUser?.uid !== owner) throw new Error('Kiosk account changed');
  const { data } = await httpsCallable<AlarmTap, { actionApplied: boolean }>(
    // The server answers after driving the lights (up to ~30 s); the tap already acted locally.
    functions, 'alarmAction', { timeout: 65_000 },
  )(tap);
  if (typeof data?.actionApplied !== 'boolean') throw new Error('Unexpected alarm tap receipt');
  return data.actionApplied;
}

export interface AlarmTestReceipt {
  ok: true;
  sessionId: string;
  ringAt?: number;
  restored?: boolean;
  phase: 'capturing' | 'running' | 'restoring' | 'restored' | 'cancelled';
}

export async function testAlarm(action: 'start' | 'end', sessionId: string, owner: string): Promise<AlarmTestReceipt> {
  await ensureSignedIn();
  if (auth.currentUser?.uid !== owner) throw new Error('Kiosk account changed');
  const result = await httpsCallable<unknown, AlarmTestReceipt>(functions, 'testAlarm', { timeout: 90_000 })({ action, sessionId });
  if (result.data.ok !== true || result.data.sessionId !== sessionId) throw new Error('Unexpected alarm test receipt');
  return result.data;
}

/** The server's pointer to the alarm test in progress (`alarm/test`): its session and, once running, its ring time. */
export interface AlarmTestPointer { sessionId: string; phase?: string; ringAt?: number }

/**
 * Follow `alarm/test`, so the kiosk plays a test's sunrise as soon as the server has captured the room
 * and started it, not when the (minute-long) start call finally returns.
 */
export function watchAlarmTest(onPointer: (pointer: AlarmTestPointer | null) => void): () => void {
  let unsub: (() => void) | undefined;
  const off = onAuthStateChanged(auth, (user) => {
    unsub?.();
    unsub = undefined;
    if (!user) return;
    unsub = onSnapshot(doc(db, 'alarm', 'test'), (snap) => {
      const d = snap.data();
      onPointer(typeof d?.sessionId === 'string'
        ? { sessionId: d.sessionId, phase: typeof d.phase === 'string' ? d.phase : undefined,
          ringAt: typeof d.ringAt === 'number' ? d.ringAt : undefined }
        : null);
    }, () => { /* offline: the start call's receipt still arrives */ });
  });
  return () => { off(); unsub?.(); };
}
