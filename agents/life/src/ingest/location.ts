import { drainPlaceQuestionsAtArrival } from '../location/place-questions-drainer';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { reverseGeocode } from '../utils/geocoding';
import { HOME_LAT, HOME_LNG } from '../utils/constants';
import {
  resolveConfig, classifyInstant, haversineM,
  type Fix, type LocationSignalConfig, type EvalPeriod,
} from '../location/location-signal';
import { processFix, loadSignalState, saveSignalState } from '../signals/location-state';
import { resolveStopGrounding, type LocationGrounding } from '../location/place-resolve';
import { listConfirmedPlaces } from '../location/place-corpus';
import { listRoutinePlaces } from '../location/routine-places';
import { openPlaceConfirmation } from '../location/place-confirm';
import { writeQueueItem } from '../brain/queue';
import { etDateOfMs } from '../location/stop-repair';

import { COL } from '../firestore/collections';
import { replacing } from '../firestore/replace';
import { RAW } from '../signals/raw-collections';
import { getLocationSettings } from '../location/settings';
import { noteZone } from '../platform/whereabouts';
export const LOCATION_SIGNAL_SCRIPT_ID = 'location-signal-v1';
const LOCATION_SIGNAL_ID = 'location-signal';

let _locSignalStatusCache: { active: boolean; atMs: number } | null = null;
const LOC_SIGNAL_STATUS_TTL_MS = 60_000;
export async function isLocationSignalActive(): Promise<boolean> {
  const nowMs = Date.now();
  if (_locSignalStatusCache && nowMs - _locSignalStatusCache.atMs < LOC_SIGNAL_STATUS_TTL_MS) {
    return _locSignalStatusCache.active;
  }
  let active = true;
  try {
    const doc = await db.collection(COL.signals).doc(LOCATION_SIGNAL_ID).get();
    if (doc.exists) active = (doc.data()?.status ?? 'active') === 'active';
  } catch { /* fail-open */ }
  _locSignalStatusCache = { active, atMs: nowMs };
  return active;
}

const etDate = etDateOfMs;

export interface LocationEvent {
  lat: number;
  lng: number;
  locationType?: string;
  activityStatus?: string;
  accuracyMeters?: number;
}

async function loadLocationConfig(): Promise<LocationSignalConfig> {
  try {
    const snap = await db.collection(COL.scripts).doc(LOCATION_SIGNAL_SCRIPT_ID).get();
    return resolveConfig(snap.exists ? (snap.data()?.config as Record<string, number>) : undefined);
  } catch {
    return resolveConfig();
  }
}

interface HomeState { atHome?: boolean; awaySinceMs?: number | null; homeSinceMs?: number | null }

async function updateHomeAwayLog(atHome: boolean, lat: number, lng: number, nowMs: number): Promise<void> {
  const ref = db.collection(RAW.locationHomeState).doc('current');
  const prev = (await ref.get()).data() as HomeState | undefined;
  const now = new Date(nowMs).toISOString();

  if (prev?.atHome === true && !atHome) {
    await db.collection(RAW.locationLog).add({ type: 'home_departure', at: now, date: etDate(nowMs) });
    await ref.set({ atHome: false, awaySinceMs: nowMs, homeSinceMs: prev.homeSinceMs ?? null });
    logger.info('LocationSignal: home_departure');
  } else if (prev?.atHome === false && atHome) {
    const awayMin = prev.awaySinceMs ? Math.round((nowMs - prev.awaySinceMs) / 60000) : null;
    await db.collection(RAW.locationLog).add({ type: 'home_arrival', at: now, awayDurationMin: awayMin, date: etDate(nowMs) });
    await ref.set({ atHome: true, homeSinceMs: nowMs, awaySinceMs: null });
    logger.info('LocationSignal: home_arrival (terminator)', { awayMin });
    await drainPlaceQuestionsAtArrival(nowMs);
  } else if (prev?.atHome === undefined) {
    await ref.set({ atHome, awaySinceMs: atHome ? null : nowMs, homeSinceMs: atHome ? nowMs : null });
  }
}

export interface BuiltStop {
  doc: Record<string, unknown>;
  grounding: LocationGrounding;
  resolved: Awaited<ReturnType<typeof resolveStopGrounding>>;
}

export async function buildStopDoc(
  closed: EvalPeriod,
  ctx?: { corpus?: Awaited<ReturnType<typeof listConfirmedPlaces>>; routines?: Awaited<ReturnType<typeof listRoutinePlaces>> },
): Promise<BuiltStop> {
  if (HOME_LAT == null || HOME_LNG == null) throw new Error('Configure home coordinates before location ingestion');
  const c = closed.centroid;
  const arrivedAtIso = new Date(closed.startMs).toISOString();
  const geo = await reverseGeocode(c.lat, c.lng).catch(() => null);
  const corpus = ctx?.corpus ?? await listConfirmedPlaces().catch(() => []);
  const routines = ctx?.routines ?? await listRoutinePlaces().catch(() => []);
  const resolved = await resolveStopGrounding(
    {
      lat:          c.lat,
      lng:          c.lng,
      accuracyM:    closed.meanAccuracyM ?? null,
      dwellMin:     closed.dwellMin,
      arrivedAtIso,
      candidates:   geo?.candidates ?? [],
    },
    corpus,
    routines,
  );
  const g: LocationGrounding = resolved.grounding;
  const doc = {
    type:         'stop',
    lat:          c.lat,
    lng:          c.lng,
    atHome:       false,
    distMeters:   Math.round(haversineM(c.lat, c.lng, HOME_LAT, HOME_LNG)),
    placeName:    g.guessedName !== 'unknown' ? g.guessedName : (geo?.placeName ?? null),
    placeConfident: g.escalation === 'assert',
    placeAddress: geo?.placeAddress ?? null,
    arrivedAt:    arrivedAtIso,
    leftAt:       new Date(closed.endMs).toISOString(),
    date:         etDate(closed.startMs),
    source:       'signal',
    fixAccuracyM: closed.meanAccuracyM ?? null,
    candidates:   geo?.candidates ?? [],
    resolvedGrounding: g,
    signal: {
      dwellMin:          closed.dwellMin,
      wanderRadiusM:     closed.wanderRadiusM,
      fixCount:          closed.fixCount,
      activityHistogram: closed.activityHistogram,
      meanAccuracyM:     closed.meanAccuracyM,
      exitReason:        closed.exitReason,
    },
  };
  return { doc, grounding: g, resolved };
}

export async function handleLocationSignal(loc: LocationEvent): Promise<void> {
  if (!(await isLocationSignalActive())) {
    logger.debug('LocationSignal: paused — skipping capture');
    return;
  }
  if (HOME_LAT == null || HOME_LNG == null) throw new Error('Configure home coordinates before location ingestion');
  const HOME = { lat: HOME_LAT, lng: HOME_LNG };
  const { lat, lng, activityStatus, accuracyMeters } = loc;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const distMeters = Math.round(haversineM(lat, lng, HOME_LAT, HOME_LNG));
  const cfg = await loadLocationConfig();
  const atHome = distMeters <= cfg.home_radius_m;

  await updateHomeAwayLog(atHome, lat, lng, nowMs);

  const fix: Fix = {
    lat, lng, tMs: nowMs,
    ...(accuracyMeters != null ? { accuracyM: accuracyMeters } : {}),
    ...(activityStatus ? { activity: activityStatus } : {}),
  };
  const prevState = await loadSignalState();
  const { state: newState, closed } = processFix(fix, prevState, cfg, HOME);
  await saveSignalState(newState);

  const instant = classifyInstant(prevState.lastFix, fix, cfg);
  const devLoc = {
    location: {
      status: instant === 'moving' ? 'in_transit' : 'stationary',
      lat, lng, atHome,
      accuracyM: accuracyMeters ?? null,
      movementState: instant,
      distMeters,
      updatedAt: now,
    },
  };
  await db.collection(COL.devices).doc('primary').set(devLoc, replacing(devLoc));
  await noteZone(lat, lng, nowMs);

  if (closed && !closed.atHome && closed.walk) {
    logger.info('LocationSignal: a walk, not a stop', {
      dwellMin: closed.dwellMin, wanderRadiusM: closed.wanderRadiusM, fixCount: closed.fixCount, walkSpreadM: cfg.walk_spread_m,
    });
  }
  if (closed && !closed.atHome && closed.meaningful) {
    const built = await buildStopDoc(closed);
    const g = built.grounding;
    const resolved = built.resolved;
    const stopRef = await db.collection(RAW.locationHistory).add(built.doc);
    logger.info('LocationSignal: stop written from closed period', {
      stopId: stopRef.id, place: g.guessedName, confidence: g.confidence,
      matched: g.matched, identity: g.identityConfidence, dwellMin: closed.dwellMin,
      candidates: (built.doc.candidates as unknown[]).length, escalation: g.escalation,
    });
    const switches = await getLocationSettings();
    if (switches.askToConfirmPlaces) try {
      const opened = await openPlaceConfirmation(resolved.stopObs, resolved.guess, resolved.decision, stopRef.id,
        (g.candidates ?? []).map(c => ({ name: c.name, distanceM: c.distanceM ?? null })));
      if (atHome && opened.action === 'ask_later') await drainPlaceQuestionsAtArrival(nowMs);
    } catch (e: any) {
      logger.warn('LocationSignal: openPlaceConfirmation failed (non-fatal)', { err: e?.message });
    }

    if (switches.rupertReviewsStops) try {
      await writeQueueItem({
        source:   { type: 'signal_insight', id: stopRef.id },
        category: 'general',
        severity: 'info',
        summary:  `Location stop closed — ${g.dwellMin} min, ${g.guessedName}`,
        payload:  { kind: 'location-stop', stopId: stopRef.id, resolvedGrounding: g },
      });
    } catch (e: any) {
      logger.warn('LocationSignal: enqueue location-stop item failed (non-fatal)', { err: e?.message });
    }
  }
}
