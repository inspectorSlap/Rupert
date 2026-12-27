// The household's shopping list: one document per product, the only writer of `shoppingList`. Two people adding the same
// thing is one line, and nothing is deleted: a line that leaves the list is marked, so it can come back.
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import type { Order } from './history';
import { ItemSchema, nameKey, recordId, sameItem, StoreSchema } from './item';

export const ListLineSchema = z.strictObject({
  ...ItemSchema.shape,
  /** Where to buy it; null when it doesn't matter. */
  store: StoreSchema.nullable(),
  state: z.enum(['needed', 'bought', 'removed']),
  /** When it was last put on the list. */
  addedAt: z.iso.datetime(),
  changedAt: z.iso.datetime(),
});
export type ListLine = z.infer<typeof ListLineSchema>;
export type Wanted = Pick<ListLine, 'name'> & Partial<Pick<ListLine, 'productId' | 'quantity' | 'unit' | 'store'>>;

const lineRef = (db: Firestore, name: string) => db.collection(COL.shoppingList).doc(recordId(nameKey(name)));

/** Put a product on the list. One already there stays as it is, except that a larger quantity is kept. */
export async function addToList(db: Firestore, wanted: Wanted, nowMs: number): Promise<{ line: ListLine; already: boolean }> {
  const at = new Date(nowMs).toISOString();
  const line = ListLineSchema.parse({ productId: null, quantity: 1, unit: null, store: null, ...wanted, state: 'needed', addedAt: at, changedAt: at });
  const ref = lineRef(db, line.name);
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    const prior = doc.exists ? ListLineSchema.parse(doc.data()) : undefined;
    if (prior?.state !== 'needed') { tx.set(ref, line); return { line, already: false }; }
    if (line.quantity <= prior.quantity) return { line: prior, already: true };
    const more = { ...prior, quantity: line.quantity, changedAt: at };
    tx.set(ref, more);
    return { line: more, already: true };
  });
}

/** What is still needed, oldest first. */
export async function readList(db: Firestore): Promise<ListLine[]> {
  const snap = await db.collection(COL.shoppingList).where('state', '==', 'needed').get();
  return snap.docs.map((d) => ListLineSchema.parse(d.data())).sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.name.localeCompare(b.name));
}

/** How many of a line are needed. False when it isn't on the list. */
export async function setQuantity(db: Firestore, name: string, quantity: number, nowMs: number): Promise<boolean> {
  const ref = lineRef(db, name);
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    const line = doc.exists ? ListLineSchema.parse(doc.data()) : undefined;
    if (line?.state !== 'needed') return false;
    tx.set(ref, ListLineSchema.parse({ ...line, quantity, changedAt: new Date(nowMs).toISOString() }));
    return true;
  });
}

/** Take a product off the list. False when it isn't on it, or when `still` says the line has changed since it was judged. */
export async function leaveList(db: Firestore, name: string, state: 'bought' | 'removed', nowMs: number, still: (l: ListLine) => boolean = () => true): Promise<boolean> {
  const ref = lineRef(db, name);
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    if (!doc.exists) return false;
    const line = ListLineSchema.parse(doc.data());
    if (line.state !== 'needed' || !still(line)) return false;
    tx.set(ref, { ...line, state, changedAt: new Date(nowMs).toISOString() });
    return true;
  });
}

/** Whether this order answers this line: it holds the product and came after the line was added. `dayOf` is the home's
 *  calendar day of a moment, for an order that has only a day. Pure. */
export function answers(order: Order, line: ListLine, dayOf: (iso: string) => string): boolean {
  const after = order.deliveredAt ? Date.parse(order.deliveredAt) >= Date.parse(line.addedAt) : order.day >= dayOf(line.addedAt);
  return after && order.items.some((i) => sameItem(i, line));
}

/** Mark bought every needed line that one of these orders answers. Returns their names. */
export async function settleList(db: Firestore, orders: Order[], dayOf: (iso: string) => string, nowMs: number): Promise<string[]> {
  const settled: string[] = [];
  const answered = (l: ListLine): boolean => orders.some((o) => answers(o, l, dayOf));
  for (const line of (await readList(db)).filter(answered)) {
    if (await leaveList(db, line.name, 'bought', nowMs, answered)) settled.push(line.name);
  }
  return settled;
}
