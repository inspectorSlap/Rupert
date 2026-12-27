import { db, admin } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';

import { COL } from '../firestore/collections';
export interface ResearchProgram {
  id?: string;

  linkedProjectId?: string;
  title: string;
  description?: string;
  trigger?: 'sleep_complete' | 'manual' | 'scheduled';
  hypothesis: string;
  hypotheses?: string[];
  status: 'draft' | 'active' | 'paused' | 'waiting_for_data' | 'archived';
  dataSources: string[];
  variables: {
    primary: string;
    predictors: string[];
  };
  correlationMethod: string;
  windowDays: number;
  alertConditions: ResearchAlertCondition[];
  tickMode: 'default' | 'priority' | 'custom';
  tickIntervalMinutes?: number | null;
  endCondition?: string | null;
  createdAt?: any;
  updatedAt?: any;
}

export interface ResearchAlertCondition {
  id: string;
  description: string;
  trigger: string;
  message: string;
  channel: 'sms' | 'push' | 'log';
}

export async function createProgram(
  program: Omit<ResearchProgram, 'id' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  const ref = db.collection(COL.researchPrograms).doc();
  await ref.set({
    ...program,
    createdAt: admin.firestore.Timestamp.now(),
    updatedAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function updateProgram(id: string, updates: Partial<ResearchProgram>): Promise<void> {
  await db.collection(COL.researchPrograms).doc(id).set(
    { ...updates, updatedAt: admin.firestore.Timestamp.now() },
    { merge: true }
  );
}

export async function pauseProgram(id: string): Promise<void> {
  await db.collection(COL.researchPrograms).doc(id).set(
    { status: 'paused', updatedAt: admin.firestore.Timestamp.now() },
    { merge: true }
  );
}

export async function archiveProgram(id: string): Promise<void> {
  await db.collection(COL.researchPrograms).doc(id).set(
    { status: 'archived', updatedAt: admin.firestore.Timestamp.now() },
    { merge: true }
  );
}

export async function getProgram(id: string): Promise<ResearchProgram | null> {
  const snap = await db.collection(COL.researchPrograms).doc(id).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() } as ResearchProgram;
}

export async function listPrograms(status?: string): Promise<(ResearchProgram & { id: string })[]> {
  let query: FirebaseFirestore.Query = db.collection(COL.researchPrograms);
  if (status) {
    query = query.where('status', '==', status);
  }
  const snap = await query.get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as ResearchProgram & { id: string }));
}

export async function seedHrvSolarProgram(): Promise<string> {
  const SEED_ID = 'hrv-solar-correlation-v1';
  const existing = await db.collection(COL.researchPrograms).doc(SEED_ID).get();

  const programBase: Omit<ResearchProgram, 'id' | 'createdAt' | 'updatedAt'> = {
    linkedProjectId: 'hrv-solar-v1',
    title:       'HRV vs Solar Weather',
    description: 'Each morning after sleep ends, analyzes the previous night\'s sleep quality, HRV, and overnight solar/geomagnetic conditions for correlations and novel patterns.',
    trigger:     'sleep_complete',
    hypothesis:  'HRV is directionally correlated with Kp index, gated by Bz orientation. Northward Bz + rising Kp elevates vagal tone; southward Bz + rising Kp suppresses it.',
    hypotheses: [
      'H1 (Positive): High Kp index with northward Bz (Bz > 0) → elevated HRV / enhanced vagal tone',
      'H2 (Negative): High Kp index with southward Bz (Bz < 0) → suppressed HRV / reduced parasympathetic activity',
      'H3 (Negative): Solar wind speed {fire:solar-wind-high} km/s predicts HRV suppression independent of Bz orientation',
      'H-auto: scan for any novel correlations between sleep stage distribution and overnight solar/geomagnetic conditions',
    ],
    status:      'waiting_for_data',
    dataSources: ['hrv', 'sleep', 'daily-metrics', 'solar-signal'],
    variables: {
      primary: 'hrv.nightly',
      predictors: [
        'solar.kp-elevated.firingMin',
        'solar.kp-severe.firingMin',
        'solar.bz-sustained.firingMin',
        'solar.bz-intense.firingMin',
        'solar.solar-wind-high.firingMin',
        'solar.kp-elevated.dayFiringMin',
        'solar.kp-severe.dayFiringMin',
        'solar.bz-sustained.dayFiringMin',
        'solar.bz-intense.dayFiringMin',
        'solar.solar-wind-high.dayFiringMin',
        'solarForecast.peakKp24h',
      ],
    },
    correlationMethod: 'pearson_rolling',
    windowDays: 30,
    alertConditions: [
      {
        id:          'high-kp-southward-bz',
        description: 'Elevated Kp AND sustained southward Bz both fired during sleep (H2 conditions)',
        trigger:     'solar.kp-elevated.firingMin > 0 && solar.bz-sustained.firingMin > 0',
        message:     'Last night ran under elevated Kp with sustained southward Bz (both Solar Storm rules firing during sleep) — the H2 condition. Compare this morning\'s HRV.',
        channel:     'push',
      },
      {
        id:          'high-kp-overnight',
        description: 'Elevated Kp fired during sleep',
        trigger:     'solar.kp-elevated.firingMin > 0',
        message:     'Elevated Kp (Solar Storm rule firing) during last night\'s sleep — log this morning\'s HRV against it.',
        channel:     'log',
      },
    ],
    tickMode:           'priority',
    tickIntervalMinutes: null,
    endCondition:        null,
  };

  if (existing.exists) {
    await db.collection(COL.researchPrograms).doc(SEED_ID).set({
      linkedProjectId: programBase.linkedProjectId,
      description: programBase.description,
      trigger:     programBase.trigger,
      hypothesis:  programBase.hypothesis,
      hypotheses:  programBase.hypotheses,
      dataSources: programBase.dataSources,
      variables:   programBase.variables,
      alertConditions: programBase.alertConditions,
      updatedAt:   admin.firestore.Timestamp.now(),
    }, { merge: true });
    logger.info('seedHrvSolarProgram: updated existing', { id: SEED_ID });
    return SEED_ID;
  }

  await db.collection(COL.researchPrograms).doc(SEED_ID).set({
    ...programBase,
    createdAt: admin.firestore.Timestamp.now(),
    updatedAt: admin.firestore.Timestamp.now(),
  });

  logger.info('seedHrvSolarProgram: seeded', { id: SEED_ID });
  return SEED_ID;
}
