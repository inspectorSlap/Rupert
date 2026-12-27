// What Home needs from a grocery store: its name, where its photos are, and answers about its products. The household brings
// its own reader (stores.ts).
import { z } from 'zod';
import type { Pictures } from '../contracts/house-groceries-v1';

/** The store has said no. Nothing more is asked of it in this run. */
export class Refused extends Error {}

const Cents = z.number().int().positive().max(1_000_000);
export const StorePriceSchema = z.strictObject({
  regularCents: Cents, nowCents: Cents,
  /** The last day of the sale, when one is on. */
  saleEnds: z.iso.date().nullable(),
});
export type StorePrice = z.infer<typeof StorePriceSchema>;
export const StoreProductSchema = z.strictObject({
  sku: z.string().regex(/^\d{1,12}$/), name: z.string().min(1).max(200), size: z.string().min(1).max(40).nullable(), picture: z.url().nullable(),
  /** Null when the store doesn't sell it just now. */
  each: StorePriceSchema.nullable(),
  /** For one pound, for what is sold by weight. */
  pound: StorePriceSchema.nullable(),
});
export type StoreProduct = z.infer<typeof StoreProductSchema>;

/** A product with what the store says about it, for one the house doesn't know yet. */
export const ListedSchema = z.strictObject({
  product: StoreProductSchema, department: z.string(), aisle: z.string(), shelf: z.string(),
  tags: z.array(z.string()), rating: z.number().min(0).max(5).nullable(), reviews: z.number().int().min(0), alcohol: z.boolean(),
});
export type Listed = z.infer<typeof ListedSchema>;

/** One department's product addresses, each ending `/shop/product/{sku}-{Name-In-Words}`; `key` is the store's number for it. */
export interface Department { key: string; addresses: string[] }
/** `product` and `listing` give null for one the store doesn't have; they throw when the store can't be reached or answers badly. */
export interface Store {
  product: (sku: string) => Promise<StoreProduct | null>;
  listing: (sku: string) => Promise<Listed | null>;
  departments: () => Promise<Department[]>;
}

/** New products asked about in a day, by department. `turn`: anything, each once, since a new fruit shares no words with the
 *  ones they buy. `like`: what most resembles what they buy, where the names run to thousands. */
export interface Pick { department: string; ask: number; by: 'turn' | 'like' }

export interface StoreKind {
  /** What HOME_STORE says to choose it. */
  id: string;
  /** As the tablets name it, up to 40 characters. */
  name: string;
  pictures: Pictures;
  /** What the daily shelf of new things is picked from. Empty for no shelf. */
  picks: Pick[];
  open: (fetchFn?: typeof fetch) => Store;
}

/** In place of a store when there is none: it has nothing, and is never asked over the network. */
export const NO_STORE: Store = { product: async () => null, listing: async () => null, departments: async () => [] };
