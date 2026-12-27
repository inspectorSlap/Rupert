// The daily round of the store: what the house buys first, then a few things it doesn't.
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { COL } from '../firestore/collections';
import { readOrders } from '../shopping/history';
import { knownProducts } from './price';
import { politely, refreshPrices, type Refreshed } from './refresh';
import { readShelf, refreshShelf, saveShelf, type Shelved } from './shelf';
import { readStoreProducts, saveStoreProduct } from './store';
import { NO_STORE } from './kind';
import { STORE } from './stores';

/** As long as a run may take. Another asked for sooner is the same one sent twice, which Google's scheduler did on the first
 *  morning, and the store was asked everything twice. */
export const ONE_RUN_MS = 30 * 60_000;

async function claimRun(db: Firestore, nowMs: number): Promise<boolean> {
  const ref = db.collection(COL.storeRuns).doc('prices');
  return db.runTransaction(async (tx) => {
    const started = (await tx.get(ref)).get('startedAt') as Timestamp | undefined;
    if (started && nowMs - started.toMillis() < ONE_RUN_MS) return false;
    tx.set(ref, { startedAt: Timestamp.fromMillis(nowMs) });
    return true;
  });
}

/** Null when a run started in the last half hour: that one does it. */
export async function checkPrices(db: Firestore, now: () => number, store = STORE?.open() ?? NO_STORE, pause = politely): Promise<{ prices: Refreshed; shelf: Shelved | null } | null> {
  if (!(await claimRun(db, now()))) return null;
  const [orders, records] = await Promise.all([readOrders(db), readStoreProducts(db)]);
  const known = [...knownProducts(orders).values()];
  const prices = await refreshPrices({ store, products: known, records, save: (r) => saveStoreProduct(db, r), now, pause });
  // A store that has said no is not asked for more.
  if (prices.stopped) return { prices, shelf: null };
  return { prices, shelf: await refreshShelf({ store, picks: STORE?.picks ?? [], known, shelf: await readShelf(db), save: (r) => saveShelf(db, r), now, pause }) };
}
