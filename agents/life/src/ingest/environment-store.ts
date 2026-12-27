import { Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { NormalizedReading } from '../environment/adapters/base';
import { SIGNALS, signalForAdapter } from '../signals/registry';
import { publishSignalOutput, patchDisplayReading } from '../signals/outputs';
import { deriveReading } from '../signals/derive/environment';

import { RAW } from '../signals/raw-collections';

export const STATE_FIELDS = ['adapterId', 'lastRun', 'lastValue', 'lastReading'];

export async function storeEnvironmentReadings(readings: NormalizedReading[]): Promise<void> {
  if (readings.length === 0) return;

  const batch = db.batch();

  for (const reading of readings) {
    const docRef = db.collection(RAW.environmentReadings).doc();
    batch.set(docRef, {
      adapterId: reading.adapterId,
      timestamp: Timestamp.fromDate(reading.timestamp),
      value: reading.value,
      unit: reading.unit,
      label: reading.label,
      ...(reading.metadata ? { metadata: reading.metadata } : {}),
    });

    const stateRef = db.collection(RAW.adapterState).doc(reading.adapterId);
    batch.set(
      stateRef,
      {
        adapterId:   reading.adapterId,
        lastRun:     Timestamp.now(),
        lastValue:   reading.value,
        lastReading: {
          value:     reading.value,
          unit:      reading.unit,
          label:     reading.label,
          timestamp: Timestamp.fromDate(reading.timestamp),
          ...(reading.metadata ? { metadata: reading.metadata } : {}),
        },
      },
      { mergeFields: STATE_FIELDS }
    );
  }

  await batch.commit();
  logger.info(`Stored ${readings.length} environment readings`, {
    adapterId: readings[0]?.adapterId,
  });
  await publishPassthroughReadings(readings);
}

async function publishPassthroughReadings(readings: NormalizedReading[]): Promise<void> {
  const lastByAdapter = new Map<string, NormalizedReading>();
  for (const r of readings) lastByAdapter.set(r.adapterId, r);
  for (const [adapterId, r] of lastByAdapter) {
    const signal = signalForAdapter(adapterId);
    if (!signal) { logger.error('environment reading with no owning signal', { adapterId }); continue; }
    if (signal === 'solar') {
      await patchDisplayReading('solar', adapterId, deriveReading(r))
        .catch((err: any) => logger.error('solar display reading publish failed', { adapterId, err: err?.message }));
      continue;
    }
    if (SIGNALS[signal].kind !== 'passthrough') continue;
    await publishSignalOutput(signal as 'xray' | 'weather' | 'work-activity', 'current', deriveReading(r), {
      from: [`${RAW.environmentReadings}?adapterId=${adapterId}`], sources: [adapterId],
    }).catch((err: any) => logger.error('signal publish failed — output stale', { signal, adapterId, err: err?.message }));
  }
}

export async function getAdapterState(adapterId: string): Promise<any> {
  const snap = await db.collection(RAW.adapterState).doc(adapterId).get();
  return snap.exists ? snap.data() : null;
}

export async function getAdapterPollIntervals(ids: readonly string[]): Promise<Record<string, number | null>> {
  const snaps = await Promise.all(ids.map(id => db.collection(RAW.adapterState).doc(id).get()));
  return Object.fromEntries(ids.map((id, i) => [id, snaps[i].get('pollIntervalMinutes') ?? null]));
}

export async function setAdapterPollInterval(adapterId: string, pollIntervalMinutes: number): Promise<void> {
  await db.collection(RAW.adapterState).doc(adapterId).set({ pollIntervalMinutes }, { merge: true });
}
