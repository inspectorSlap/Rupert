import { settings } from '../profile/settings';
import { db, admin } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';

import { COL, SUB } from '../firestore/collections';

export interface ResearchProjectDoc {
  id?: string;
  title:       string;
  description: string;
  status:      'active' | 'paused' | 'archived';
  dataSources: string[];
  tags?:       string[];
  createdAt?:  any;
  updatedAt?:  any;
}

export interface HypothesisDoc {
  id?:        string;
  label:      string;
  text:       string;
  direction:  'positive' | 'negative' | 'exploratory';
  status:     'untested' | 'supported' | 'contradicted' | 'inconclusive';
  notes?:     string[];
  createdAt?: any;
  updatedAt?: any;
}

export async function getProject(id: string): Promise<(ResearchProjectDoc & { id: string }) | null> {
  const doc = await db.collection(COL.research_projects).doc(id).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...doc.data() } as ResearchProjectDoc & { id: string };
}

export async function listProjects(status?: string): Promise<(ResearchProjectDoc & { id: string })[]> {
  let q: FirebaseFirestore.Query = db.collection(COL.research_projects);
  if (status) q = q.where('status', '==', status);
  const snap = await q.get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as ResearchProjectDoc & { id: string }));
}

export async function listHypotheses(projectId: string): Promise<(HypothesisDoc & { id: string })[]> {
  const snap = await db.collection(COL.research_projects).doc(projectId)
    .collection(SUB.hypotheses).orderBy('label').get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as HypothesisDoc & { id: string }));
}

export async function updateHypothesis(
  projectId: string,
  hypId: string,
  updates: Partial<Omit<HypothesisDoc, 'id' | 'createdAt'>>,
): Promise<void> {
  await db.collection(COL.research_projects).doc(projectId).collection(SUB.hypotheses).doc(hypId).set(
    { ...updates, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
    { merge: true },
  );
}

const PROJECT_ID  = 'hrv-solar-v1';
const HYPOTHESES = settings.researchHypotheses;

export async function seedResearchProjects(): Promise<{ created: boolean }> {
  const projectRef = db.collection(COL.research_projects).doc(PROJECT_ID);
  const existing   = await projectRef.get();

  if (!existing.exists) {
    await projectRef.set({
      title:       'HRV vs Solar Weather',
      description: 'Tracks the observed correlation between overnight geomagnetic conditions (Kp, Bz, solar wind) and next-morning HRV. Primary focus: Bz orientation as a gate on Kp-driven HRV suppression.',
      status:      'active',
      dataSources: ['hrv', 'sleep', 'noaa-kp', 'noaa-bz', 'solar-wind', 'noaa-xray'],
      tags:        ['hrv', 'solar', 'geomagnetic', 'sleep'],
      createdAt:   admin.firestore.FieldValue.serverTimestamp(),
      updatedAt:   admin.firestore.FieldValue.serverTimestamp(),
    });
    logger.info('seedResearchProjects: created project', { id: PROJECT_ID });
  }

  for (const { id: hypId, ...hyp } of HYPOTHESES) {
    const hypRef = projectRef.collection(SUB.hypotheses).doc(hypId);
    const hypSnap = await hypRef.get();
    if (!hypSnap.exists) {
      await hypRef.set({
        ...hyp,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logger.info('seedResearchProjects: created hypothesis', { projectId: PROJECT_ID, hypId });
    }
  }

  return { created: !existing.exists };
}
