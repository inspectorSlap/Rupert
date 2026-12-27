import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export function briefDateOf(ref: unknown): string | null {
  const m = /^morningBrief\/(\d{4}-\d{2}-\d{2})$/.exec(String(ref ?? ''));
  return m ? m[1] : null;
}

export async function markQuestionAnswered(ref: unknown, questionId: unknown, answer: string): Promise<boolean> {
  const date = briefDateOf(ref);
  if (!date || typeof questionId !== 'string') return false;
  const docRef = db.collection(COL.morningBrief).doc(date);
  return db.runTransaction(async tx => {
    const snap = await tx.get(docRef);
    const qs = (snap.get('meta.questions') ?? []) as any[];
    const i = qs.findIndex(q => q?.id === questionId);
    if (i < 0) return false;
    qs[i] = { ...qs[i], answeredAt: new Date().toISOString(), answer: answer.slice(0, 1000) };
    tx.update(docRef, { 'meta.questions': qs, updatedAt: admin.firestore.Timestamp.now() });
    return true;
  });
}
