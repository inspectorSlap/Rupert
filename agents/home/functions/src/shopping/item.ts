// What a household item is, for both the list and the history. Pure.
import { createHash } from 'node:crypto';
import { z } from 'zod';

const trimmed = (max: number) => z.string().transform((s) => s.replace(/\s+/g, ' ').trim()).pipe(z.string().min(1).max(max));

export const StoreSchema = trimmed(80);
export const ItemSchema = z.strictObject({
  name: trimmed(200),
  /** The store service's id for the exact product, when known: what lets the same product be picked again. */
  productId: trimmed(80).nullable(),
  quantity: z.number().positive().max(999),
  /** `each`, `lb`…, as the source wrote it. */
  unit: trimmed(20).nullable(),
});
export type Item = z.infer<typeof ItemSchema>;

/** A name as it is compared: case, accents, punctuation and spacing don't make a different product. */
export const nameKey = (name: string): string =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || name.trim().toLowerCase();

/** The same product: the same id when both have one, or the same name. */
export const sameItem = (a: Pick<Item, 'name' | 'productId'>, b: Pick<Item, 'name' | 'productId'>): boolean =>
  (a.productId !== null && a.productId === b.productId) || nameKey(a.name) === nameKey(b.name);

/** A document id from the parts that identify a record. JSON keeps ("a","bc") and ("ab","c") apart. */
export const recordId = (...parts: string[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);
