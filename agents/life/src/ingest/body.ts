import { z } from 'zod';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';

import { RAW } from '../signals/raw-collections';
import { refreshBody } from './refresh';
const BodyReadingSchema = z.object({
  source:    z.enum(['withings', 'garmin', 'healthconnect', 'manual']),
  date:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weight_lb: z.number().min(50).max(500).optional(),
  weight_kg: z.number().min(20).max(250).optional(),
  body_fat:  z.number().min(1).max(60).optional(),
  bmi:       z.number().min(10).max(60).optional(),
  muscle_kg: z.number().optional(),
  bone_kg:   z.number().optional(),
});

export type BodyReading = z.infer<typeof BodyReadingSchema>;

export async function handleBodyDataIngest(req: { body: any }): Promise<{ status: number; body: any }> {
  const rawPayload = Array.isArray(req.body) ? req.body : [req.body];
  const results: { date: string; ok: boolean; error?: string }[] = [];

  for (const item of rawPayload) {
    const parsed = BodyReadingSchema.safeParse(item);
    if (!parsed.success) {
      results.push({ date: item?.date ?? 'unknown', ok: false, error: parsed.error.message });
      continue;
    }

    const r = parsed.data;
    const weight_lb = r.weight_lb ?? (r.weight_kg ? r.weight_kg * 2.20462 : undefined);
    const weight_kg = r.weight_kg ?? (r.weight_lb ? r.weight_lb / 2.20462 : undefined);

    try {
      await db.collection(RAW.bodyReadings).doc(`${r.date}_${r.source}`).set({
        source:    r.source,
        date:      r.date,
        weight_lb: weight_lb ?? null,
        weight_kg: weight_kg ?? null,
        body_fat:  r.body_fat ?? null,
        bmi:       r.bmi ?? null,
        muscle_kg: r.muscle_kg ?? null,
        bone_kg:   r.bone_kg ?? null,
        recordedAt: admin.firestore.Timestamp.now(),
      });
      logger.info('Body reading stored', { date: r.date, source: r.source, weight_lb });

      await refreshBody(r.date);
      results.push({ date: r.date, ok: true });
    } catch (err: any) {
      logger.error('Failed to store body reading', { err: err?.message });
      results.push({ date: r.date, ok: false, error: err?.message });
    }
  }

  const allOk = results.every(r => r.ok);
  return { status: allOk ? 200 : 207, body: { ok: allOk, results } };
}
