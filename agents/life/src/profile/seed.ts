import { settings } from './settings';
import { db, admin } from '../firestore/admin';

import { COL } from '../firestore/collections';
export async function seedProfile(): Promise<{ sections: string[] }> {
  const ts = admin.firestore.Timestamp.now();
  const seeded: string[] = [];

  await db.collection(COL.profile).doc('static').set({
    ...settings.static,
    updatedAt: ts,
  }, { merge: true });
  seeded.push('static');

  await db.collection(COL.profile).doc('work').set({
    ...settings.work,
    updatedAt: ts,
  }, { merge: true });
  seeded.push('work');

  await db.collection(COL.profile).doc('personal').set({
    ...settings.personal,
    updatedAt: ts,
  }, { merge: true });
  seeded.push('personal');

  await db.collection(COL.profile).doc('learning').set(
    { initialized: true, updatedAt: ts },
    { merge: true }
  );
  seeded.push('learning');

  return { sections: seeded };
}
