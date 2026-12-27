import { db, admin } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';

const COLLECTION = 'proactiveBulletin';

export async function hasAlerted(moduleId: string, key: string): Promise<boolean> {
  const docId = `${moduleId}:${key}`;
  try {
    const doc = await db.collection(COLLECTION).doc(docId).get();
    if (!doc.exists) return false;
    const data      = doc.data() as any;
    const expiresMs = data.expiresAt?.toMillis?.() ?? 0;
    return Date.now() < expiresMs;
  } catch (err: any) {
    logger.warn('proactiveBulletin.hasAlerted: read failed — assuming not alerted', {
      moduleId, key, err: err?.message,
    });
    return false;
  }
}

export async function markAlerted(
  moduleId: string,
  key:      string,
  expiresAt: Date,
  payload?: Record<string, unknown>,
): Promise<void> {
  const docId = `${moduleId}:${key}`;
  try {
    await db.collection(COLLECTION).doc(docId).set({
      moduleId,
      key,
      alertedAt: admin.firestore.Timestamp.now(),
      expiresAt: admin.firestore.Timestamp.fromDate(expiresAt),
      ...(payload ? { payload } : {}),
    });
  } catch (err: any) {
    logger.warn('proactiveBulletin.markAlerted: write failed', {
      moduleId, key, err: err?.message,
    });
  }
}

export async function clearExpired(): Promise<void> {
  try {
    const snap = await db.collection(COLLECTION)
      .where('expiresAt', '<=', admin.firestore.Timestamp.now())
      .get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
    logger.info(`proactiveBulletin.clearExpired: removed ${snap.size} expired entries`);
  } catch (err: any) {
    logger.warn('proactiveBulletin.clearExpired: failed', { err: err?.message });
  }
}
