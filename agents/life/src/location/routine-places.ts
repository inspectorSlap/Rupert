import { settings } from '../profile/settings';
import { db } from '../firestore/admin';
import { haversineMeters } from '../utils/geo';
import type { ConfirmedPlace, PlaceCategory } from './place-corpus';

import { COL } from '../firestore/collections';
import { clockOf } from '../platform/local-time';
export interface RoutinePlace {
  id:       string;
  placeId:  string;
  label:    string;
  days:     number[];
  startMin: number;
  endMin:   number;
  radiusM:  number;
  enabled:  boolean;
}

export interface RoutineMatch {
  routineId:   string;
  placeId:     string;
  name:        string;
  category:    PlaceCategory;
  lat:         number;
  lng:         number;
  distanceM:   number;
  label:       string;
  windowLabel: string;
}

const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function etDayAndMinutes(iso: string): { day: number; minutes: number } | null {
  const at = clockOf(iso, settings.static.timezone);
  return at && { day: at.weekday, minutes: at.hour * 60 + at.minute };
}

function fmtMin(m: number): string {
  const hh = Math.floor(m / 60), mm = m % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
function fmtDays(days: number[]): string {
  const s = [...days].sort((a, b) => a - b);
  if (s.length === 5 && s.every((d, i) => d === i + 1)) return 'M–F';
  if (s.length === 7) return 'daily';
  return s.map(d => DAY_ABBR[d] ?? d).join(',');
}
export function windowLabel(r: RoutinePlace): string {
  return `${fmtDays(r.days)} ${fmtMin(r.startMin)}–${fmtMin(r.endMin)}`;
}

export async function listRoutinePlaces(): Promise<RoutinePlace[]> {
  const snap = await db.collection(COL.routinePlaces).get();
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<RoutinePlace, 'id'>) }));
}

export async function upsertRoutinePlace(r: Partial<RoutinePlace> & { placeId: string }): Promise<string> {
  const days = Array.isArray(r.days) ? r.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6) : [];
  const doc = {
    placeId:  String(r.placeId),
    label:    String(r.label ?? '').slice(0, 80) || 'Routine',
    days,
    startMin: Math.max(0, Math.min(1439, Math.round(Number(r.startMin ?? 0)))),
    endMin:   Math.max(0, Math.min(1439, Math.round(Number(r.endMin ?? 0)))),
    radiusM:  Math.max(50, Math.min(3000, Math.round(Number(r.radiusM ?? 500)))),
    enabled:  r.enabled !== false,
  };
  const ref = r.id ? db.collection(COL.routinePlaces).doc(r.id) : db.collection(COL.routinePlaces).doc();
  await ref.set(doc, { merge: true });
  return ref.id;
}

export async function deleteRoutinePlace(id: string): Promise<void> {
  await db.collection(COL.routinePlaces).doc(id).delete();
}

export function matchRoutine(
  input: { lat: number; lng: number; arrivedAtIso: string },
  routines: RoutinePlace[],
  corpus: ConfirmedPlace[],
): RoutineMatch | null {
  const dt = etDayAndMinutes(input.arrivedAtIso);
  if (!dt) return null;
  const byId = new Map(corpus.map(p => [p.id, p]));

  let best: RoutineMatch | null = null;
  for (const r of routines) {
    if (!r.enabled) continue;
    if (!Array.isArray(r.days) || !r.days.includes(dt.day)) continue;
    if (dt.minutes < r.startMin || dt.minutes > r.endMin) continue;
    const place = byId.get(r.placeId);
    if (!place || typeof place.lat !== 'number' || typeof place.lng !== 'number') continue;
    const distanceM = Math.round(haversineMeters(input.lat, input.lng, place.lat, place.lng));
    if (distanceM > r.radiusM) continue;
    if (!best || distanceM < best.distanceM) {
      best = {
        routineId: r.id, placeId: r.placeId, name: place.name, category: place.category,
        lat: place.lat, lng: place.lng, distanceM, label: r.label, windowLabel: windowLabel(r),
      };
    }
  }
  return best;
}
