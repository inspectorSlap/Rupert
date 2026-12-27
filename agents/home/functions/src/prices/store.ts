// What the store says of each product the house buys: the only reader and writer of `storeProducts`, one document per
// product, under the house's name for it.
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import { recordId } from '../shopping/item';
import { StoreProductSchema } from './kind';

const RecordSchema = z.strictObject({
  key: z.string().min(1),
  /** The store's number for it; null when no listing could be told to be the same product. */
  sku: z.string().nullable(),
  /** When a listing was last looked for. */
  soughtAt: z.iso.datetime().nullable(),
  /** When the store last answered about it, and what it said. */
  checkedAt: z.iso.datetime().nullable(), product: StoreProductSchema.nullable(),
});
export type StoreRecord = z.infer<typeof RecordSchema>;

export async function readStoreProducts(db: Firestore): Promise<Map<string, StoreRecord>> {
  const snap = await db.collection(COL.storeProducts).get();
  return new Map(snap.docs.map((d) => RecordSchema.parse(d.data())).map((r) => [r.key, r]));
}

export async function saveStoreProduct(db: Firestore, record: StoreRecord): Promise<void> {
  await db.collection(COL.storeProducts).doc(recordId(record.key)).set(RecordSchema.parse(record));
}
