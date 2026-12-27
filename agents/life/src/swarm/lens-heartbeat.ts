import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { probeLens } from '../platform/providers';

const current = () => db.collection(COL.lensHealth).doc('current');

/** Records whether the lens answers. A private quality refresh keeps its own readings in the same document. */
export async function checkLensHeartbeat(probe: typeof probeLens = probeLens): Promise<void> {
  if (process.env.RUPERT_LIFE_MODEL !== 'lens') return;
  const { ok, error } = await probe();
  await current().set({ heartbeatOk: ok, heartbeatError: error, polledAt: new Date().toISOString(),
    updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
}

/** The last lens readings, or null when Life calls Claude directly and has no lens. */
export async function readLensHealth(): Promise<FirebaseFirestore.DocumentData | null> {
  if (process.env.RUPERT_LIFE_MODEL === 'direct') return null;
  return (await current().get()).data() ?? null;
}
