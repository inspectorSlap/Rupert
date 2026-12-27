import { db, admin } from '../firestore/admin';

import { COL, SUB } from '../firestore/collections';
export interface ResearchAnnotation {
  id?: string;
  title?: string;
  type: 'note' | 'datapoint' | 'anomaly' | 'adjustment';
  text: string;
  date: string;
  addedBy: string;
  timestamp?: any;
}

export async function addAnnotation(
  programId: string,
  annotation: Omit<ResearchAnnotation, 'id' | 'timestamp'>
): Promise<string> {
  const ref = db.collection(COL.researchPrograms).doc(programId)
    .collection(SUB.annotations).doc();
  await ref.set({
    ...annotation,
    timestamp: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function getRecentAnnotations(
  programId: string,
  limit = 5
): Promise<(ResearchAnnotation & { id: string })[]> {
  const snap = await db.collection(COL.researchPrograms).doc(programId)
    .collection(SUB.annotations)
    .orderBy('timestamp', 'desc')
    .limit(limit)
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as ResearchAnnotation & { id: string }));
}
