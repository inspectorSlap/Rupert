// What the household bought: one document per order, the only writer of `shoppingOrders`. An order is recorded once. A
// second import of it changes nothing, and one that disagrees is reported, never written over what is there.
import { isDeepStrictEqual } from 'node:util';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import { ItemSchema, nameKey, recordId, StoreSchema } from './item';

const Cents = z.number().int().min(0).max(1_000_000);
/** One line of an order. Prices are for the whole line, in cents, and null when the source doesn't say. */
export const BoughtItemSchema = z.strictObject({
  ...ItemSchema.shape,
  paidCents: Cents.nullable(),
  /** What the line would have cost off sale. Null when it wasn't on sale, or the source doesn't say. */
  regularCents: Cents.nullable(),
}).refine((i) => i.regularCents === null || (i.paidCents !== null && i.regularCents > i.paidCents), 'a regular price must be above the price paid');
export type BoughtItem = z.infer<typeof BoughtItemSchema>;

export const OrderSchema = z.strictObject({
  /** The service the order went through. */
  source: z.enum(['instacart', 'other']),
  /** The source's own order number; or the store and day, when the source gives none. */
  ref: z.string().min(1).max(120),
  store: StoreSchema,
  /** The home's calendar day it was bought or delivered. */
  day: z.iso.date(),
  /** The moment it was delivered, when the source says. */
  deliveredAt: z.iso.datetime().nullable(),
  items: z.array(BoughtItemSchema).min(1).max(500),
});
export type Order = z.infer<typeof OrderSchema>;

const orderId = (o: Order): string => recordId(o.source, o.ref);
/** getAll and a batch both take this many comfortably. */
const CHUNK = 100;

export interface Recorded { added: Order[]; unchanged: number; conflicts: Order[] }

export async function recordOrders(db: Firestore, orders: Order[]): Promise<Recorded> {
  const out: Recorded = { added: [], unchanged: 0, conflicts: [] };
  const parsed = orders.map((o) => OrderSchema.parse(o));
  if (new Set(parsed.map(orderId)).size !== parsed.length) throw new Error('the same order appears twice in one import');
  for (let i = 0; i < parsed.length; i += CHUNK) {
    const chunk = parsed.slice(i, i + CHUNK);
    const refs = chunk.map((o) => db.collection(COL.shoppingOrders).doc(orderId(o)));
    const there = await db.getAll(...refs);
    const batch = db.batch();
    const fresh: Order[] = [];
    chunk.forEach((order, n) => {
      if (!there[n]!.exists) { batch.create(refs[n]!, order); fresh.push(order); }
      else if (isDeepStrictEqual(there[n]!.data(), order)) out.unchanged += 1;
      else out.conflicts.push(order);
    });
    await batch.commit();
    out.added.push(...fresh);
  }
  return out;
}

/** Every order, oldest first. */
export async function readOrders(db: Firestore): Promise<Order[]> {
  const snap = await db.collection(COL.shoppingOrders).orderBy('day').get();
  return snap.docs.map((d) => OrderSchema.parse(d.data()));
}

export interface Bought { name: string; productId: string | null; days: string[]; stores: string[] }

/** Each product with the days it was bought, most often bought first. Two lines of one order, or two orders in a day, are
 *  one day. Products are joined by name across stores; the newest name and id are the ones shown. Pure. */
export function tally(orders: Order[]): Bought[] {
  const byName = new Map<string, { last: string; name: string; productId: string | null; days: Set<string>; stores: Set<string> }>();
  for (const o of [...orders].sort((a, b) => a.day.localeCompare(b.day))) {
    for (const item of o.items) {
      const key = nameKey(item.name);
      const b = byName.get(key) ?? { last: '', name: '', productId: null, days: new Set<string>(), stores: new Set<string>() };
      Object.assign(b, { last: o.day, name: item.name, productId: item.productId ?? b.productId });
      b.days.add(o.day); b.stores.add(o.store);
      byName.set(key, b);
    }
  }
  return [...byName.values()].sort((a, b) => b.days.size - a.days.size || b.last.localeCompare(a.last) || a.name.localeCompare(b.name))
    .map(({ name, productId, days, stores }) => ({ name, productId, days: [...days], stores: [...stores] }));
}
