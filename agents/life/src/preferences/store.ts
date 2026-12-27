import { db, admin } from '../firestore/admin';
import * as logger   from 'firebase-functions/logger';
import { z }         from 'zod';
import { LearningEvent, LearningModule } from './schema';

import { COL } from '../firestore/collections';

const _cache: Record<string, { data: unknown; at: number }> = {};
const CACHE_TTL = 5 * 60 * 1000;

export const PreferenceStore = {

  async get<T>(
    module:   string,
    schema:   z.ZodType<T>,
    defaults: T,
  ): Promise<T> {
    const now    = Date.now();
    const cached = _cache[module];
    if (cached && now - cached.at < CACHE_TTL) {
      return cached.data as T;
    }

    try {
      const doc  = await db.collection(COL.userPreferences).doc(module).get();
      const raw  = doc.exists ? { ...doc.data() } : defaults;
      const parsed = schema.parse(raw);
      _cache[module] = { data: parsed, at: now };
      return parsed;
    } catch (err: any) {
      logger.warn(`PreferenceStore.get(${module}): parse failed, using defaults`, {
        err: err?.message,
      });
      return defaults;
    }
  },

  async save(module: string, data: Record<string, unknown>): Promise<void> {
    await db.collection(COL.userPreferences).doc(module).set(
      { ...data, updatedAt: admin.firestore.Timestamp.now() },
      { merge: true },
    );
    delete _cache[module];
  },

  invalidate(module?: string): void {
    if (module) {
      delete _cache[module];
    } else {
      for (const k of Object.keys(_cache)) delete _cache[k];
    }
  },

  async recordEvent(
    module:    LearningModule,
    eventType: string,
    payload:   Record<string, unknown>,
  ): Promise<void> {
    await db.collection(COL.learningEvents).add({
      module,
      eventType,
      payload,
      timestamp: admin.firestore.Timestamp.now(),
    } satisfies Omit<LearningEvent, 'timestamp'> & { timestamp: any });
  },
};
