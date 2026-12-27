import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { RAW } from '../signals/raw-collections';

/**
 * Whose record is the night. One source at a time, chosen on the Signals page (Sleep Quality), so two devices never mix.
 * `phone` is whatever writes sleep to Health Connect: Samsung Health, a watch's app, another ring's app.
 * To add a source: give it an id here and have its reader call saveNight with it.
 */
export const SLEEP_SOURCES = { ultrahuman: 'Ultrahuman ring', phone: 'My phone (Health Connect or Samsung Health)' } as const;
export type SleepSourceId = keyof typeof SLEEP_SOURCES;
export const DEFAULT_SLEEP_SOURCE: SleepSourceId = 'ultrahuman';
export const isSleepSource = (v: unknown): v is SleepSourceId => typeof v === 'string' && v in SLEEP_SOURCES;

export async function chosenSleepSource(): Promise<SleepSourceId> {
  const snap = await db.collection(COL.scripts).where('functionName', '==', 'sleep-quality').limit(1).get().catch(() => null);
  const v = snap && !snap.empty ? snap.docs[0].data()?.config?.sleepSource : null;
  return isSleepSource(v) ? v : DEFAULT_SLEEP_SOURCE;
}

/** Keeps a night, if `source` is the chosen one. Fields a source doesn't have are null, never 0. */
export async function saveNight(source: SleepSourceId, date: string, night: Record<string, unknown>): Promise<boolean> {
  if (source !== await chosenSleepSource()) return false;
  const now = admin.firestore.Timestamp.now();
  await db.collection(RAW.sleepSessions).doc(date).set({ ...night, createdAt: now, updatedAt: now }, { merge: true });
  return true;
}

interface PhoneSleep { startTime: string; endTime: string; totalDurationMinutes?: number; durationMinutes?: number; sleepScore?: number; stages?: { type: string; startTime: string; endTime: string; durationMinutes?: number }[] }

/** A sleep the phone sent, in the shape every reader of the sleep signal knows. */
export function nightFromPhone(date: string, s: PhoneSleep) {
  const stages = s.stages ?? [];
  const minutes = (type: string) => stages.length ? Math.round(stages.filter(x => x.type === type).reduce((n, x) => n + (Date.parse(x.endTime) - Date.parse(x.startTime)) / 60_000, 0)) : null;
  const deep = minutes('DEEP_SLEEP'), rem = minutes('REM'), light = minutes('LIGHT_SLEEP');
  const inBed = Math.round((Date.parse(s.endTime) - Date.parse(s.startTime)) / 60_000);
  const asleep = deep != null && rem != null && light != null && deep + rem + light > 0 ? deep + rem + light : s.totalDurationMinutes ?? s.durationMinutes ?? inBed;
  const session = {
    startTime: s.startTime, endTime: s.endTime, stages,
    sleepScore: s.sleepScore && s.sleepScore > 0 ? s.sleepScore : null, // the phone sends 0 when there is no score
    totalDurationMinutes: asleep, timeInBedMinutes: inBed, deepMinutes: deep, remMinutes: rem, lightMinutes: light,
    efficiencyPct: inBed > 0 && stages.length ? Math.round(100 * asleep / inBed) : null,
    source: 'phone', dataDate: date, _type: 'sleep',
  };
  return { ...session, sessionDate: date, sessions: [session] };
}
