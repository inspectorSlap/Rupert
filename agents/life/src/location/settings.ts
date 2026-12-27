import { settings } from '../profile/settings';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export const LOCATION_SETTINGS_DOC = 'location';
export const LOCATION_SWITCHES = ['askToConfirmPlaces', 'rupertReviewsStops', 'weatherFollowsPhone', 'placesInBrief'] as const;
export type LocationSwitch = typeof LOCATION_SWITCHES[number];
export type LocationSettings = Record<LocationSwitch, boolean> & { updatedAt: string | null; updatedBy: string | null };

export const LOCATION_SWITCH_TEXT: Record<LocationSwitch, string> = {
  askToConfirmPlaces: settings.askToConfirmPlacesText,
  rupertReviewsStops: 'Rupert looks at each stop and names the place (one model call per stop)',
  weatherFollowsPhone: "Weather is fetched for the phone's position (off: for home)",
  placesInBrief: settings.placesInBriefText,
};

const TTL_MS = 60_000;
let _cache: { at: number; v: LocationSettings } | null = null;

function shape(d: Record<string, any>): LocationSettings {
  const out = Object.fromEntries(LOCATION_SWITCHES.map(k => [k, d[k] !== false])) as Record<LocationSwitch, boolean>;
  return { ...out, updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : null, updatedBy: d.updatedBy ?? null };
}

export async function getLocationSettings(opts: { fresh?: boolean } = {}): Promise<LocationSettings> {
  if (!opts.fresh && _cache && Date.now() - _cache.at < TTL_MS) return _cache.v;
  let d: Record<string, any> = {};
  try { d = (await db.collection(COL.settings).doc(LOCATION_SETTINGS_DOC).get()).data() ?? {}; } catch { /* fail open */ }
  const v = shape(d);
  _cache = { at: Date.now(), v };
  return v;
}

export async function setLocationSettings(patch: Record<string, unknown>, updatedBy: 'chat' | 'pwa'): Promise<LocationSettings> {
  const write: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (!(LOCATION_SWITCHES as readonly string[]).includes(k)) throw new Error(`unknown location setting "${k}"; the settings are ${LOCATION_SWITCHES.join(', ')}`);
    if (typeof v !== 'boolean') throw new Error(`${k} must be true or false`);
    write[k] = v;
  }
  if (!Object.keys(write).length) throw new Error('nothing to change');
  await db.collection(COL.settings).doc(LOCATION_SETTINGS_DOC).set({ ...write, updatedAt: admin.firestore.Timestamp.now(), updatedBy }, { merge: true });
  _cache = null;
  return getLocationSettings({ fresh: true });
}
