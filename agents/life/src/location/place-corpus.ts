import { settings } from '../profile/settings';
import { admin, db } from '../firestore/admin';
import { haversineMeters } from '../utils/geo';

import { COL } from '../firestore/collections';

export const MERGE_RADIUS_M = 90;

export const SAME_NAME_RADIUS_M = 300;

export const MAX_EVIDENCE = 60;

export type PlaceCategory =
  | 'coffee'
  | 'grocery'
  | 'restaurant'
  | 'home_improvement'
  | 'dispensary'
  | 'electronics'
  | 'books'
  | 'school'
  | 'recreation'
  | 'medical'
  | 'other';

export interface ConfirmedPlace {
  id:              string;
  name:            string;
  category:        PlaceCategory;
  lat:             number;
  lng:             number;

  aliases:         string[];
  confirmedCount:  number;

  visits?:         string[];

  rejections?:     string[];

  notHere?:        string[];
  lastConfirmedAt: admin.firestore.Timestamp;
  createdAt:       admin.firestore.Timestamp;
  source:          string;
}

export async function listConfirmedPlaces(): Promise<ConfirmedPlace[]> {
  const snap = await db.collection(COL.confirmedPlaces).get();
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<ConfirmedPlace, 'id'>) }));
}

export async function getConfirmedPlace(id: string): Promise<ConfirmedPlace | null> {
  const doc = await db.collection(COL.confirmedPlaces).doc(id).get();
  return doc.exists ? ({ id: doc.id, ...(doc.data() as Omit<ConfirmedPlace, 'id'>) }) : null;
}

export async function reinforceConfirmedPlace(id: string, at?: string): Promise<void> {
  const ref = db.collection(COL.confirmedPlaces).doc(id);
  const cur = (await ref.get()).data() as Partial<ConfirmedPlace> | undefined;
  await ref.set(
    {
      confirmedCount:  admin.firestore.FieldValue.increment(1),
      lastConfirmedAt: admin.firestore.Timestamp.now(),
      ...(at ? { visits: withTime(cur?.visits, at) } : {}),
    },
    { merge: true },
  );
}

const norm = (s: string) => s.trim().toLowerCase();

export const withTime = (xs: string[] | undefined, at: string): string[] =>
  [...new Set([...(xs ?? []), at])].sort().slice(-MAX_EVIDENCE);

export const sameBusiness = (p: Pick<ConfirmedPlace, 'name' | 'aliases'>, name: string): boolean =>
  [p.name, ...(p.aliases ?? [])].some(n => norm(n) === norm(name));

export function planConfirmation(
  places: Pick<ConfirmedPlace, 'id' | 'name' | 'aliases' | 'lat' | 'lng'>[],
  c: { name: string; lat: number; lng: number; alias?: string; rejected?: string[] },
): { target: string | null; rejectedIds: string[]; alias: string | null; unalias: string | null; notHere: string[]; notHereOn: string | null } {
  const all = places.map(p => ({ p, d: haversineMeters(c.lat, c.lng, p.lat, p.lng) })).sort((a, b) => a.d - b.d);
  const near = all.filter(x => x.d <= MERGE_RADIUS_M);
  const sameNameNear = all.filter(x => x.d <= SAME_NAME_RADIUS_M);
  const rejected = (c.rejected ?? []).filter(r => r && norm(r) !== norm(c.name));
  const rejectedName = (p: { name: string }) => rejected.some(r => norm(r) === norm(p.name));
  const target = sameNameNear.find(x => sameBusiness(x.p, c.name) && !rejectedName(x.p))?.p ?? null;
  const unalias = !target ? near.find(x => rejectedName(x.p) && sameBusiness(x.p, c.name))?.p.id ?? null : null;
  const rejectedIds = near.filter(x => x.p.id !== target?.id && rejected.some(r => sameBusiness(x.p, r))).map(x => x.p.id);
  const alias = c.alias && norm(c.alias) !== norm(c.name) && !rejected.some(r => norm(r) === norm(c.alias!))
    && !near.some(x => x.p.id !== target?.id && sameBusiness(x.p, c.alias!)) ? c.alias : null;
  const notHere = rejected.filter(r => !near.some(x => sameBusiness(x.p, r)));
  const notHereOn = target && near.some(x => x.p.id === target.id) ? target.id : near[0]?.p.id ?? null;
  return { target: target?.id ?? null, rejectedIds, alias, unalias, notHere, notHereOn };
}

export async function recordRejectionsAt(c: { lat: number; lng: number; names: string[]; at: string }): Promise<string[]> {
  const plan = planConfirmation(await listConfirmedPlaces(), { name: '\u0000', lat: c.lat, lng: c.lng, rejected: c.names });
  await addRejections(plan.rejectedIds, c.at);
  if (plan.notHere.length && plan.notHereOn) await addNotHere(plan.notHereOn, plan.notHere);
  return plan.rejectedIds;
}
async function addNotHere(id: string, names: string[]): Promise<void> {
  const ref = db.collection(COL.confirmedPlaces).doc(id);
  const cur = (await ref.get()).data() as Partial<ConfirmedPlace> | undefined;
  const have = new Map((cur?.notHere ?? []).map(n => [norm(n), n]));
  for (const n of names) have.set(norm(n), n);
  await ref.set({ notHere: [...have.values()].slice(-MAX_EVIDENCE) }, { merge: true });
}
async function addRejections(ids: string[], at: string): Promise<void> {
  for (const id of ids) {
    const ref = db.collection(COL.confirmedPlaces).doc(id);
    const cur = (await ref.get()).data() as Partial<ConfirmedPlace> | undefined;
    await ref.set({ rejections: withTime(cur?.rejections, at) }, { merge: true });
  }
}

export async function upsertConfirmedPlace(params: {
  name:      string;
  category:  PlaceCategory;
  lat:       number;
  lng:       number;

  alias?:    string;

  rejected?: string[];

  at?:       string;
}): Promise<string> {
  const plan = planConfirmation(await listConfirmedPlaces(), params);
  if (params.at && plan.rejectedIds.length) await addRejections(plan.rejectedIds, params.at);
  if (plan.notHere.length && plan.notHereOn) await addNotHere(plan.notHereOn, plan.notHere);
  if (plan.unalias) {
    const ref = db.collection(COL.confirmedPlaces).doc(plan.unalias);
    const cur = (await ref.get()).data() as Partial<ConfirmedPlace> | undefined;
    await ref.set({ aliases: (cur?.aliases ?? []).filter(a => norm(a) !== norm(params.name)) }, { merge: true });
  }
  if (plan.target) {
    const ref = db.collection(COL.confirmedPlaces).doc(plan.target);
    const cur = (await ref.get()).data() as Partial<ConfirmedPlace> | undefined;
    await ref.set({
      ...(plan.alias && !sameBusiness({ name: cur?.name ?? '', aliases: cur?.aliases ?? [] }, plan.alias) ? { aliases: [...(cur?.aliases ?? []), plan.alias] } : {}),
      ...(params.at ? { visits: withTime(cur?.visits, params.at) } : {}),
      confirmedCount:  admin.firestore.FieldValue.increment(1),
      lastConfirmedAt: admin.firestore.Timestamp.now(),
    }, { merge: true });
    return plan.target;
  }
  const ref = db.collection(COL.confirmedPlaces).doc();
  const doc: Omit<ConfirmedPlace, 'id'> = {
    name:            params.name,
    category:        params.category,
    lat:             params.lat,
    lng:             params.lng,
    aliases:         plan.alias ? [plan.alias] : [],
    ...(plan.notHere.length && !plan.notHereOn ? { notHere: plan.notHere } : {}),
    confirmedCount:  1,
    ...(params.at ? { visits: [params.at] } : {}),
    lastConfirmedAt: admin.firestore.Timestamp.now(),
    createdAt:       admin.firestore.Timestamp.now(),
    source:          settings.confirmationSource,
  };
  await ref.set(doc);
  return ref.id;
}

export const PLACE_CATEGORY_AFFINITY: Record<PlaceCategory, number> = {
  coffee:            1.0,
  dispensary:        1.0,
  grocery:           0.9,
  restaurant:        0.9,
  home_improvement:  0.8,
  books:             0.8,
  electronics:       0.8,
  school:            0.7,
  recreation:        0.6,
  medical:           0.4,
  other:             0.3,
};
