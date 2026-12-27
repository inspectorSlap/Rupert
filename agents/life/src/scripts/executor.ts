import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { ScriptDoc, ScriptContext } from './types';
import { SCRIPT_REGISTRY } from './registry';
import { SCRIPT_TIMEOUT_MS } from '../utils/constants';
import { getLatestDailyMetrics as dbGetLatestDailyMetrics } from '../signals/raw-read';

import { COL } from '../firestore/collections';
import { RAW } from '../signals/raw-collections';

export async function getScriptsByOwner(ownerId: string): Promise<(ScriptDoc & { id: string })[]> {
  const snap = await db.collection(COL.scripts)
    .where('ownerId', '==', ownerId)
    .where('enabled', '==', true)
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as ScriptDoc & { id: string }));
}

export async function getScriptById(id: string): Promise<(ScriptDoc & { id: string }) | null> {
  const doc = await db.collection(COL.scripts).doc(id).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...doc.data() } as ScriptDoc & { id: string };
}

export async function saveScript(script: Omit<ScriptDoc, 'id' | 'createdAt'>): Promise<string> {
  const ref = await db.collection(COL.scripts).add({
    ...script,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return ref.id;
}

export async function updateScriptState(
  scriptId: string,
  updates: { lastRunAt: admin.firestore.FieldValue; lastResult: Record<string, any>; currentState: Record<string, any> }
): Promise<void> {
  await db.collection(COL.scripts).doc(scriptId).update(updates);
}

function buildContext(script: ScriptDoc & { id: string }): ScriptContext {
  return {
    now: new Date(),

    async getLatestReading(adapterId: string): Promise<any | null> {
      const doc = await db.collection(RAW.adapterState).doc(adapterId).get();
      if (!doc.exists) return null;
      return doc.data()?.lastReading ?? null;
    },

    async getRecentReadings(adapterId: string, minutes: number): Promise<any[]> {
      const since = new Date(Date.now() - minutes * 60 * 1000);
      const snap  = await db.collection(RAW.environmentReadings)
        .where('adapterId', '==', adapterId)
        .where('timestamp', '>=', admin.firestore.Timestamp.fromDate(since))
        .orderBy('timestamp', 'desc')
        .get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },

    async getLatestBodyReadings(limit: number): Promise<any[]> {
      const snap = await db.collection(RAW.bodyReadings)
        .orderBy('date', 'desc')
        .limit(limit)
        .get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },

    async getLatestSleepSession(): Promise<any | null> {
      const snap = await db.collection(RAW.sleepSessions)
        .orderBy('sessionDate', 'desc')
        .limit(1)
        .get();
      if (snap.empty) return null;
      return { id: snap.docs[0].id, ...snap.docs[0].data() };
    },

    async getRecentSleepSessions(days: number): Promise<any[]> {
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
      const snap = await db.collection(RAW.sleepSessions)
        .where('sessionDate', '>=', since)
        .orderBy('sessionDate', 'desc')
        .get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },

    getLatestDailyMetrics: dbGetLatestDailyMetrics,

    async getRecentDailyMetrics(days: number): Promise<any[]> {
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
      const snap = await db.collection(RAW.dailyMetrics)
        .where('date', '>=', since)
        .orderBy('date', 'desc')
        .get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },

    async getRecentHrvAverages(days: number): Promise<{ sessionDate: string; avgRmssd: number }[]> {
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
      const snap = await db.collection(RAW.hrvReadings)
        .where('sessionDate', '>=', since)
        .orderBy('sessionDate', 'desc')
        .get();
      const byDate: Record<string, number[]> = {};
      snap.docs.forEach(d => {
        const data = d.data();
        const date: string = data.sessionDate;
        const val: number  = typeof data.value === 'number' ? data.value : 0;
        if (!byDate[date]) byDate[date] = [];
        byDate[date].push(val);
      });
      return Object.entries(byDate)
        .map(([sessionDate, vals]) => ({
          sessionDate,
          avgRmssd: Math.round(vals.reduce((s, v) => s + v, 0) / vals.length),
        }))
        .sort((a, b) => b.sessionDate.localeCompare(a.sessionDate));
    },

    getLastResult(): Record<string, any> | null {
      return script.lastResult ?? null;
    },

    config: script.config ?? {},
  };
}

export interface ExecutorResult {
  ok:      boolean;
  result?: Record<string, any>;
  error?:  string;
  durationMs: number;
}

export async function executeScript(script: ScriptDoc & { id: string }): Promise<ExecutorResult> {
  const fn = SCRIPT_REGISTRY[script.functionName];
  if (!fn) {
    logger.error('executor: unknown script function', { functionName: script.functionName, scriptId: script.id });
    return { ok: false, error: `Unknown function: ${script.functionName}`, durationMs: 0 };
  }

  const startMs = Date.now();
  const ctx     = buildContext(script);

  try {
    const result = await Promise.race([
      fn(ctx),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Script timeout')), SCRIPT_TIMEOUT_MS)
      ),
    ]);

    const durationMs = Date.now() - startMs;
    logger.info('executor: script complete', { scriptId: script.id, name: script.name, durationMs });

    await updateScriptState(script.id, {
      lastRunAt:    admin.firestore.FieldValue.serverTimestamp(),
      lastResult:   result,
      currentState: script.currentState ?? {},
    });

    return { ok: true, result, durationMs };

  } catch (err: any) {
    const durationMs = Date.now() - startMs;
    logger.error('executor: script failed', { scriptId: script.id, err: err?.message, durationMs });
    return { ok: false, error: err?.message, durationMs };
  }
}
