import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, SINGLETON_IDS } from '../lib/types';
import { parentAddressMap } from '../lib/parents';
import { settings } from '../profile/settings';

/**
 * Write who has an address, by id, where the kiosk reads its settings, so it offers no one else. The addresses are in
 * a secret, so the page can't be told when it is packaged. Nothing is written while every parent has one.
 */
export async function tellKioskWhoGetsMail(db: Firestore): Promise<void> {
  const mailTo = Object.keys(parentAddressMap());
  const ref = db.collection(COLLECTIONS.appConfig).doc(SINGLETON_IDS.appConfig);
  const snap = await ref.get();
  if (!snap.exists) return; // not set up yet
  const told: unknown = snap.get('mailTo');
  if (told === undefined ? mailTo.length === settings.parents.length : JSON.stringify(told) === JSON.stringify(mailTo)) return;
  await ref.set({ mailTo }, { merge: true });
}
