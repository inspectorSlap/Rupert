import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export interface StopIdentity {
  stopId: string;
  likely?: { name: string; confidence: number; reasoning: string; correlationId?: string; at: string } | null;
  confirmed?: { name: string; source: 'question' | 'chat' | 'pwa'; requestId?: string | null; at: string } | null;
  rejected?: string[];
}
export type PlaceSource = 'confirmed' | 'likely' | 'guess';

const norm = (s: string) => s.trim().toLowerCase();

export function effectivePlace(stop: { placeName?: string | null; placeConfident?: boolean; resolvedGrounding?: { guessedName?: string | null } | null }, id: StopIdentity | null | undefined):
  { placeName: string | null; placeConfident: boolean; placeSource: PlaceSource; placeLikelyConfidence?: number } {
  const rejected = new Set((id?.rejected ?? []).map(norm));
  if (id?.confirmed?.name) return { placeName: id.confirmed.name, placeConfident: true, placeSource: 'confirmed' };
  if (id?.likely?.name && !rejected.has(norm(id.likely.name))) {
    return { placeName: id.likely.name, placeConfident: false, placeSource: 'likely', placeLikelyConfidence: id.likely.confidence };
  }
  const mech = stop.placeName ?? null;
  if (mech && !rejected.has(norm(mech))) return { placeName: mech, placeConfident: stop.placeConfident !== false, placeSource: 'guess' };
  const guessed = stop.resolvedGrounding?.guessedName ?? null;
  if (guessed && guessed !== 'unknown' && !rejected.has(norm(guessed))) return { placeName: guessed, placeConfident: false, placeSource: 'guess' };
  return { placeName: null, placeConfident: false, placeSource: 'guess' };
}

export function placeLabel(s: { placeName?: string | null; placeSource?: PlaceSource | string | null }): string | null {
  if (!s.placeName) return null;
  return s.placeSource === 'confirmed' ? s.placeName : `${s.placeName}?`;
}

export async function readStopIdentities(stopIds: string[]): Promise<Map<string, StopIdentity>> {
  const ids = [...new Set(stopIds.filter(Boolean))];
  const out = new Map<string, StopIdentity>();
  for (let i = 0; i < ids.length; i += 100) {
    const snaps = await db.getAll(...ids.slice(i, i + 100).map(id => db.collection(COL.stopIdentities).doc(id)));
    for (const s of snaps) if (s.exists) out.set(s.id, { stopId: s.id, ...(s.data() as any) });
  }
  return out;
}

export async function withStopIdentities<T extends { id?: string; placeName?: string | null; placeConfident?: boolean; resolvedGrounding?: { guessedName?: string | null } | null }>(stops: T[]): Promise<(T & ReturnType<typeof effectivePlace>)[]> {
  const ids = await readStopIdentities(stops.map(s => s.id ?? '')).catch(() => new Map<string, StopIdentity>());
  return stops.map(s => ({ ...s, ...effectivePlace(s, s.id ? ids.get(s.id) : null) }));
}

export async function recordLikelyPlace(stopId: string, likely: { name: string; confidence: number; reasoning: string; correlationId?: string }): Promise<void> {
  await db.collection(COL.stopIdentities).doc(stopId).set({ stopId, likely: { ...likely, at: new Date().toISOString() }, updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
}

export async function recordConfirmedPlace(stopId: string, name: string, source: 'question' | 'chat' | 'pwa', requestId?: string | null, rejected: string[] = []): Promise<void> {
  await db.collection(COL.stopIdentities).doc(stopId).set({
    stopId, confirmed: { name, source, requestId: requestId ?? null, at: new Date().toISOString() },
    ...(rejected.length ? { rejected: admin.firestore.FieldValue.arrayUnion(...rejected) } : {}),
    updatedAt: admin.firestore.Timestamp.now(),
  }, { merge: true });
}

export async function recordRejectedPlaces(stopId: string, names: string[]): Promise<void> {
  if (!names.length) return;
  await db.collection(COL.stopIdentities).doc(stopId).set({ stopId, rejected: admin.firestore.FieldValue.arrayUnion(...names), updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
}
