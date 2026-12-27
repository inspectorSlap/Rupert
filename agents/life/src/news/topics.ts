import { db, admin } from '../firestore/admin';

import { COL } from '../firestore/collections';
export interface NewsTopic {
  id?: string;
  title: string;
  keywords: string[];
  domains: string[];
  priority: 'high' | 'normal' | 'background';
  autoExpireAt?: string | null;
  active: boolean;
}

export async function createTopic(topic: Omit<NewsTopic, 'id'>): Promise<string> {
  const ref = db.collection(COL.newsTopics).doc();
  await ref.set({
    ...topic,
    createdAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function updateTopic(id: string, updates: Partial<NewsTopic>): Promise<void> {
  await db.collection(COL.newsTopics).doc(id).set(updates, { merge: true });
}

export async function deleteTopic(id: string): Promise<void> {
  await db.collection(COL.newsTopics).doc(id).set({ active: false }, { merge: true });
}

export async function listActiveTopics(): Promise<(NewsTopic & { id: string })[]> {
  const snap = await db.collection(COL.newsTopics).where('active', '==', true).get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as NewsTopic & { id: string }));
}

export async function getSeenArticleIds(topicId: string): Promise<string[]> {
  const snap = await db.collection(COL.newsTopics).doc(topicId).get();
  if (!snap.exists) return [];
  const data = snap.data();
  return Array.isArray(data?.seenArticleIds) ? data.seenArticleIds : [];
}

export async function markArticlesSeen(topicId: string, articleIds: string[]): Promise<void> {
  await db.collection(COL.newsTopics).doc(topicId).set(
    { seenArticleIds: admin.firestore.FieldValue.arrayUnion(...articleIds) },
    { merge: true }
  );
}
