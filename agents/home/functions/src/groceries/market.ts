// This week at the store, for planning: today's price of what the house buys, and a shelf of things it never has.
import type { Firestore } from 'firebase-admin/firestore';
import { homeDay } from '../platform/home';
import { knownProducts, priceOf } from '../prices/price';
import { offer, readShelf } from '../prices/shelf';
import { readStoreProducts } from '../prices/store';
import { readOrders } from '../shopping/history';
import type { Market } from './plan';

export async function readMarket(db: Firestore, nowMs: number): Promise<Market> {
  const [orders, store, shelf] = await Promise.all([readOrders(db), readStoreProducts(db), readShelf(db)]);
  const known = knownProducts(orders), today = homeDay(nowMs);
  const prices: Market['prices'] = new Map();
  for (const k of known.values()) {
    const p = priceOf(k, store.get(k.key), today, nowMs);
    if (p) prices.set(k.key, p);
  }
  return { prices, shelf: offer(shelf, [...known.values()].map((k) => k.name), today, nowMs) };
}

/** What of the market would change a plan: the sales on what the house buys. New things on the shelf, which come every night,
 *  are no reason to plan again: the ideas would change under whoever is choosing. Pure. */
export const marketDigest = (m: Market): unknown => [...m.prices].filter(([, p]) => !p.dated && p.nowCents < p.regularCents).map(([k, p]) => [k, p.nowCents]).sort();
