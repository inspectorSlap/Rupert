import { z } from 'zod';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';

import { RAW } from '../signals/raw-collections';
import { refreshDay } from './refresh';
const BackfillDaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hrv: z.array(z.object({
    timestamp: z.string(),
    rmssd: z.number().min(0).max(300),
  })).optional(),
  restingHeartRate: z.number().min(20).max(300).optional(),
});

const BackfillHealthSchema = z.object({
  records: z.array(BackfillDaySchema).min(1).max(90),
});

export async function handleHealthBackfill(req: { body: any }): Promise<{ status: number; body: any }> {
  const parsed = BackfillHealthSchema.safeParse(req.body);
  if (!parsed.success) {
    return { status: 400, body: { error: 'Validation failed', details: parsed.error.message } };
  }

  const { records } = parsed.data;

  const hrvEntries: { date: string; timestamp: string; rmssd: number }[] = [];
  for (const day of records) {
    if (day.hrv?.length) {
      for (const r of day.hrv) {
        hrvEntries.push({ date: day.date, timestamp: r.timestamp, rmssd: r.rmssd });
      }
    }
  }

  const BATCH_SIZE = 400;
  let hrvWritten = 0;
  for (let i = 0; i < hrvEntries.length; i += BATCH_SIZE) {
    const chunk = hrvEntries.slice(i, i + BATCH_SIZE);
    const batch = db.batch();
    for (const entry of chunk) {
      const docId = `hrv_${entry.timestamp.replace(/[:.]/g, '-')}`;
      batch.set(db.collection(RAW.hrvReadings).doc(docId), {
        adapterId:   'galaxy-ring',
        timestamp:   entry.timestamp,
        value:       entry.rmssd,
        unit:        'ms',
        sessionDate: entry.date,
        backfilled:  true,
      });
    }
    await batch.commit();
    hrvWritten += chunk.length;
  }

  let rhrWritten = 0;
  for (const day of records) {
    if (day.restingHeartRate === undefined) continue;
    const ref  = db.collection(RAW.dailyMetrics).doc(day.date);
    const snap = await ref.get();
    if (!snap.exists || !(snap.data() as any)?.restingHeartRate) {
      await ref.set(
        {
          restingHeartRate: day.restingHeartRate,
          sessionDate:      day.date,
          date:             day.date,
          updatedAt:        admin.firestore.Timestamp.now(),
        },
        { merge: true },
      );
      rhrWritten++;
      await refreshDay(day.date, ['heart-rate']);
    }
  }

  logger.info('handleHealthBackfill complete', {
    datesProcessed: records.length,
    hrvWritten,
    rhrWritten,
  });
  return {
    status: 200,
    body: { ok: true, datesProcessed: records.length, hrvWritten, rhrWritten },
  };
}
