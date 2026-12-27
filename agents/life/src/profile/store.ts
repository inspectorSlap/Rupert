import { db, admin } from '../firestore/admin';
import { LearningEntry, LearningCategory } from './schema';

import { COL, SUB } from '../firestore/collections';

export type ProfileSection = 'static' | 'work' | 'personal';

export async function getProfile(section: ProfileSection): Promise<any | null> {
  const doc = await db.collection(COL.profile).doc(section).get();
  return doc.exists ? doc.data() : null;
}

export async function saveProfile(section: ProfileSection, data: Record<string, any>): Promise<void> {
  await db.collection(COL.profile).doc(section).set(
    { ...data, updatedAt: admin.firestore.Timestamp.now() },
    { merge: true }
  );
}

export async function getLearningEntries(limit = 100): Promise<LearningEntry[]> {
  const snap = await db
    .collection(COL.profile)
    .doc('learning')
    .collection(SUB.entries)
    .where('flaggedForRemoval', '==', false)
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as LearningEntry));
}

export async function addLearningEntry(
  entry: Omit<LearningEntry, 'id' | 'flaggedForRemoval' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  const now = admin.firestore.Timestamp.now();
  const ref = await db
    .collection(COL.profile)
    .doc('learning')
    .collection(SUB.entries)
    .add({
      ...entry,
      flaggedForRemoval: false,
      createdAt: now,
      updatedAt: now,
    });
  return ref.id;
}

export async function flagLearningEntry(id: string): Promise<void> {
  await db
    .collection(COL.profile)
    .doc('learning')
    .collection(SUB.entries)
    .doc(id)
    .update({ flaggedForRemoval: true, updatedAt: admin.firestore.Timestamp.now() });
}

export async function addRupertLearning(
  category: LearningCategory,
  content: string,
  confidence = 0.7
): Promise<string> {
  return addLearningEntry({ source: 'rupert', category, content, confidence });
}

export async function getFullProfile(): Promise<Record<string, any>> {
  const [staticDoc, workDoc, personalDoc, learning] = await Promise.all([
    db.collection(COL.profile).doc('static').get(),
    db.collection(COL.profile).doc('work').get(),
    db.collection(COL.profile).doc('personal').get(),
    getLearningEntries(50),
  ]);

  return {
    static:   staticDoc.exists   ? staticDoc.data()   : {},
    work:     workDoc.exists      ? workDoc.data()      : {},
    personal: personalDoc.exists  ? personalDoc.data()  : {},
    learning,
  };
}
