import { settings } from '../profile/settings';
import { z } from 'zod';
import * as logger from 'firebase-functions/logger';
import { saveHealthConnectSleep, saveHrvReadings, saveDailyMetrics, saveRawIngest, recordCurrentHr, saveStepRecords } from './health-store';
import { checkWakeSettled } from '../signals/wake';
import { db, admin } from '../firestore/admin';
import { HOME_LAT, HOME_LNG, HOME_RADIUS_METERS } from '../utils/constants';
import { handleLocationSignal } from './location';
import { refreshLocation } from './refresh';
import { reverseGeocode } from '../utils/geocoding';

import { COL } from '../firestore/collections';
import { replacing } from '../firestore/replace';
import { RAW } from '../signals/raw-collections';
import { localDay } from '../platform/local-time';
const HrvReadingSchema = z.object({
  timestamp: z.string(),
  rmssd: z.number().min(0).max(300),
});

const SleepStageSchema = z.object({
  type: z.enum(['AWAKE', 'REM', 'LIGHT_SLEEP', 'DEEP_SLEEP']),
  startTime: z.string(),
  endTime: z.string(),
  durationMinutes: z.number().optional(),
});

const SleepSessionSchema = z.object({
  startTime: z.string(),
  endTime: z.string(),
  totalDurationMinutes: z.number().optional(),
  durationMinutes: z.number().optional(),
  sleepScore: z.number().min(0).max(100).optional(),
  stages: z.array(SleepStageSchema).default([]),
});

const HealthIngestSchema = z.object({
  deviceId: z.string().min(8).max(64),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sleep: SleepSessionSchema.optional(),
  hrv: z.array(HrvReadingSchema).default([]),
  daily: z
    .object({
      restingHeartRate: z.number().optional(),
      activeCalories: z.number().optional(),
      steps: z.number().optional(),
    })
    .optional(),
  location: z
    .object({
      locationType: z.enum(['departure', 'waypoint', 'arrival', 'checkin']).optional(),
      lat: z.number(),
      lng: z.number(),
      activityStatus: z.string().optional(),
      accuracyMeters: z.number().optional(),
    })
    .optional(),
  stepRecords: z.array(z.object({
    origin: z.string().max(200),
    start:  z.string(),
    end:    z.string(),
    count:  z.number().nonnegative(),
  })).max(5000).optional(),
  diagnostics: z.record(z.string(), z.unknown()).optional(),
});

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export type HealthIngestPayload = z.infer<typeof HealthIngestSchema>;

export async function handleHealthIngest(req: { body: any }): Promise<{ status: number; body: any }> {
  const parsed = HealthIngestSchema.safeParse(req.body);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: 'Validation failed', details: parsed.error.message },
    };
  }

  const payload = parsed.data;
  if (payload.location && (HOME_LAT == null || HOME_LNG == null)) {
    throw new Error('Configure home coordinates before location ingestion');
  }

  await saveRawIngest(payload.deviceId, payload.sessionDate, payload);

  if (payload.sleep) {
    await saveHealthConnectSleep(payload.sessionDate, payload.sleep);
  }

  if (payload.hrv.length > 0) {
    await saveHrvReadings(payload.sessionDate, payload.hrv);
  }

  if (payload.daily) {
    const { restingHeartRate: directorHr, ...dailyNoHr } = payload.daily;
    await saveDailyMetrics(payload.sessionDate, dailyNoHr, 'android_bridge');
    if (typeof directorHr === 'number') {
      await recordCurrentHr(payload.sessionDate, 'rupert_director', directorHr);
    }

  }

  if (payload.location) {
    try {
    if (process.env['LOCATION_SIGNAL_ENGINE_DISABLED'] === 'true') {
    const { lat, lng, locationType = 'arrival', activityStatus, accuracyMeters } = payload.location;
    const fixAccuracyM = typeof accuracyMeters === 'number' ? Math.round(accuracyMeters) : null;
    const distMeters = haversineMeters(lat, lng, HOME_LAT!, HOME_LNG!);
    const atHome     = distMeters <= HOME_RADIUS_METERS;
    const now        = new Date().toISOString();
    const todayDate  = localDay(new Date(), settings.static.timezone);

    if (locationType === 'checkin') {
      const geo = atHome ? null : await reverseGeocode(lat, lng).catch(() => null);

      const openStopSnap = await db.collection(RAW.locationHistory)
        .where('type', '==', 'stop')
        .where('leftAt', '==', null)
        .orderBy('arrivedAt', 'desc')
        .limit(1)
        .get()
        .catch(() => null);

      const openStop = openStopSnap?.docs[0] ?? null;
      const openStopData = openStop ? openStop.data() : null;
      const openStopDist = openStopData
        ? haversineMeters(lat, lng, openStopData.lat, openStopData.lng)
        : Infinity;

      if (openStop && openStopDist <= 305) {
        const updates: Record<string, unknown> = { updatedAt: now };
        if (!openStopData!.placeName && geo?.placeName) {
          updates.placeName    = geo.placeName;
          updates.placeAddress = geo.placeAddress ?? null;
        }
        await openStop.ref.update(updates);
        logger.info('Location: checkin refreshed open stop', {
          stopId: openStop.id, lat, lng, atHome, distMeters: Math.round(openStopDist),
        });
      } else {
        const openTransitSnap = await db.collection(RAW.locationHistory)
          .where('type', '==', 'transit')
          .where('endedAt', '==', null)
          .orderBy('startedAt', 'desc')
          .limit(1)
          .get()
          .catch(() => null);
        if (openTransitSnap && !openTransitSnap.empty) {
          await openTransitSnap.docs[0].ref.update({ endedAt: now });
          logger.info('Location: checkin closed open transit', {
            transitId: openTransitSnap.docs[0].id,
          });
        }

        const stopRef = await db.collection(RAW.locationHistory).add({
          type:         'stop',
          lat,
          lng,
          atHome,
          distMeters:   Math.round(distMeters),
          placeName:    geo?.placeName    ?? null,
          placeAddress: geo?.placeAddress ?? null,
          fixAccuracyM,
          candidates:           geo?.candidates ?? [],
          chosenProminenceRank: geo?.chosenProminenceRank ?? null,
          arrivedAt:    now,
          leftAt:       null,
          date:         todayDate,
          source:       'checkin',
        });
        logger.info('Location: checkin created stop (arrival fallback)', {
          stopId: stopRef.id, lat, lng, atHome, distMeters: Math.round(distMeters),
          placeName: geo?.placeName,
        });
      }

      await db.collection(COL.devices).doc('primary').set(
        {
          location: {
            status:       'stationary',
            lat,
            lng,
            atHome,
            placeName:    geo?.placeName ?? null,
            placeAddress: geo?.placeAddress ?? null,
            updatedAt:    now,
          },
        },
        { merge: true }
      );
      logger.info('Location: checkin', { lat, lng, atHome, distMeters: Math.round(distMeters) });

    } else if (locationType === 'departure') {
      const openStop = await db.collection(RAW.locationHistory)
        .where('type', '==', 'stop')
        .where('leftAt', '==', null)
        .orderBy('arrivedAt', 'desc')
        .limit(1).get();
      if (!openStop.empty) {
        await openStop.docs[0].ref.update({ leftAt: now });
      }

      if (atHome) {
        const geo = await reverseGeocode(lat, lng).catch(() => null);
        await db.collection(RAW.locationHistory).add({
          type:         'stop',
          lat,
          lng,
          atHome:       true,
          distMeters:   Math.round(distMeters),
          placeName:    geo?.placeName ?? null,
          placeAddress: geo?.placeAddress ?? null,
          arrivedAt:    now,
          leftAt:       now,
          date:         todayDate,
          isDepartureAnchor: true,
        });
      }

      await db.collection(RAW.locationHistory).add({
        type:       'transit',
        startedAt:  now,
        endedAt:    null,
        waypoints:  [],
        date:       todayDate,
      });

      await db.collection(COL.devices).doc('primary').set(
        { location: { status: 'in_transit', departedAt: now, updatedAt: now } },
        { merge: true }
      );
      logger.info('Location: departure logged', { lat, lng, activityStatus });

    } else if (locationType === 'waypoint') {
      const openTransit = await db.collection(RAW.locationHistory)
        .where('type', '==', 'transit')
        .where('endedAt', '==', null)
        .orderBy('startedAt', 'desc')
        .limit(1).get();
      if (!openTransit.empty) {
        const waypoint = { lat, lng, activityStatus: activityStatus ?? 'unknown', timestamp: now };
        await openTransit.docs[0].ref.update({
          waypoints: admin.firestore.FieldValue.arrayUnion(waypoint),
        });
      }

      await db.collection(COL.devices).doc('primary').set(
        { location: { status: 'in_transit', lastWaypointAt: now, updatedAt: now } },
        { merge: true }
      );
      logger.info('Location: waypoint logged', { lat, lng, activityStatus });

    } else {
      const openTransit = await db.collection(RAW.locationHistory)
        .where('type', '==', 'transit')
        .where('endedAt', '==', null)
        .orderBy('startedAt', 'desc')
        .limit(1).get();
      if (!openTransit.empty) {
        await openTransit.docs[0].ref.update({ endedAt: now });
      }

      const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
      const staleTransits = await db.collection(RAW.locationHistory)
        .where('type', '==', 'transit')
        .where('endedAt', '==', null)
        .where('startedAt', '<=', fourHoursAgo)
        .get();
      for (const doc of staleTransits.docs) {
        await doc.ref.update({ endedAt: now });
      }

      const geo = await reverseGeocode(lat, lng).catch(() => null);

      const stopRef = await db.collection(RAW.locationHistory).add({
        type:         'stop',
        lat,
        lng,
        atHome,
        distMeters:   Math.round(distMeters),
        placeName:    geo?.placeName ?? null,
        placeAddress: geo?.placeAddress ?? null,
        fixAccuracyM,
        candidates:           geo?.candidates ?? [],
        chosenProminenceRank: geo?.chosenProminenceRank ?? null,
        arrivedAt:    now,
        leftAt:       null,
        date:         todayDate,
        geofence: {
          lat,
          lng,
          radiusMeters: 152,
        },
      });

      await db.collection(COL.devices).doc('primary').set(
        {
          location: {
            status:       'stationary',
            lat,
            lng,
            atHome,
            placeName:    geo?.placeName ?? null,
            placeAddress: geo?.placeAddress ?? null,
            arrivedAt:    now,
            updatedAt:    now,
            stopId:       stopRef.id,
          },
        },
        { merge: true }
      );
      logger.info('Location: arrival logged', {
        lat, lng, atHome, distMeters: Math.round(distMeters),
        placeName: geo?.placeName, stopId: stopRef.id,
      });
    }
    } else {
      await handleLocationSignal(payload.location);
    }
    } catch (locErr: any) {
      logger.warn('Location processing failed (non-fatal)', { err: locErr?.message });
    }
  }

  if (payload.location) await refreshLocation();

  if (payload.stepRecords) await saveStepRecords(payload.sessionDate, payload.stepRecords);

  let wakeupDetected = false;
  if (payload.sleep || payload.stepRecords) {
    const wake = await checkWakeSettled(payload.sessionDate);
    if (wake.detected) {
      wakeupDetected = true;
      logger.info('ingestHealth: wake_detected', {
        sessionDate: payload.sessionDate, endTime: wake.endTime, reason: wake.reason,
      });
    } else {
      logger.info('ingestHealth: wake not yet settled', {
        sessionDate: payload.sessionDate, endTime: wake.endTime, reason: wake.reason,
      });
    }
  }

  const deviceUpdate: Record<string, unknown> = {
    lastHealthSyncAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (payload.diagnostics) {
    deviceUpdate.lastDiagnostics = {
      ...payload.diagnostics,
      receivedAt: new Date().toISOString(),
    };
  }
  await db.collection(COL.devices).doc('primary').set(deviceUpdate, replacing(deviceUpdate));

  return {
    status: 200,
    body: { ok: true, sessionDate: payload.sessionDate, wakeupDetected },
  };
}
