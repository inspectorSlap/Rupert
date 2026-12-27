// Things the house has never bought, for Rupert to suggest from, without reading the store's whole catalogue. The store's product names come free, sorted by
// department. Each day a few names are picked and only those are asked about, so a shelf worth choosing from builds up.
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import { nameKey } from '../shopping/item';
import { FRESH_MS, storePrice, type Known, type Price } from './price';
import { ListedSchema, Refused, type Department, type Listed, type Pick, type Store } from './kind';
import { STORE } from './stores';
import { wordsOf } from './words';

/** Shelf products asked about again in a day, the longest unchecked first, so their prices and sales stay true. */
const RECHECK = 40;
/** A shelf product whose price is older than this is not offered. */
const OFFER_MS = 7 * 24 * 3_600_000;
/** Then one it passed over is looked at again: what isn't sold in December may be in March. */
const SEASON_MS = 90 * 24 * 3_600_000;
/** Shown to Rupert at once. Fresh food has its own share, or the many snacks on sale would crowd it out. */
const MAX_FRESH = 28;
const MAX_OTHER = 32;
const FRESH = /^(Produce|Meat|Seafood)/;
const MAX_PER_AISLE = 6;
const NOT_FOOD = new Set(['orchid', 'bouquet', 'rose', 'plant', 'flower', 'floral', 'arrangement', 'vase', 'candle', 'wreath', 'poinsettia', 'tulip', 'lily', 'succulent', 'balloon', 'pumpkin', 'gourd', 'corsage', 'planter', 'inch', 'dog', 'cat', 'pet', 'basket', 'gift', 'tray', 'platter']);
/** Aisles, not departments: fruit and vegetables are in "Produce & Floral". */
const NOT_AISLES = /floral|flower|plant|pet |pets|candle|gift|party|catering/i;

export const ShelfRecordSchema = z.strictObject({
  sku: z.string(), askedAt: z.iso.datetime(),
  /** Null when the store doesn't carry it here just now, or it isn't for suggesting: left alone for a season. */
  listed: ListedSchema.nullable(),
});
export type ShelfRecord = z.infer<typeof ShelfRecordSchema>;

export async function readShelf(db: Firestore): Promise<ShelfRecord[]> {
  return (await db.collection(COL.storeShelf).get()).docs.map((d) => ShelfRecordSchema.parse(d.data()));
}
export async function saveShelf(db: Firestore, r: ShelfRecord): Promise<void> {
  await db.collection(COL.storeShelf).doc(r.sku).set(ShelfRecordSchema.parse(r));
}

const turn = (sku: string): string => createHash('sha256').update(sku).digest('hex');

/** Today's new names. A name whose every word the house already knows is one it buys, or another size of it. Pure. */
export function pickNames(picks: Pick[], departments: Department[], known: string[], asked: Set<string>): string[] {
  const house = new Map<string, number>();
  for (const name of known) for (const w of new Set(wordsOf(name))) house.set(w, (house.get(w) ?? 0) + 1);
  const out: string[] = [];
  for (const { department, ask, by } of picks) {
    const d = departments.find((x) => x.key === department);
    const names = (d?.addresses ?? []).flatMap((a) => {
      const m = /\/shop\/product\/(\d+)-(.+)$/.exec(a);
      const words = m ? [...new Set(wordsOf(m[2]!.replace(/-/g, ' ')))] : [];
      if (!m || !words.length || asked.has(m[1]!) || words.some((w) => NOT_FOOD.has(w)) || words.every((w) => house.has(w))) return [];
      // Alike: how much they buy of what it is, shared over its words, so a long name doesn't win by length.
      return [{ sku: m[1]!, like: words.reduce((n, w) => n + Math.log1p(house.get(w) ?? 0), 0) / Math.sqrt(words.length) }];
    });
    names.sort((a, b) => (by === 'like' ? b.like - a.like : 0) || turn(a.sku).localeCompare(turn(b.sku)));
    out.push(...names.slice(0, ask).map((n) => n.sku));
  }
  return out;
}

const worth = (l: Listed, known: Set<string>): boolean =>
  !l.alcohol && (l.product.each !== null || l.product.pound !== null) && !NOT_AISLES.test(`${l.aisle} ${l.shelf} `) && !known.has(nameKey(l.product.name));

export interface ShelfDeps {
  store: { [K in 'departments' | 'listing']: Store[K] }; picks: Pick[]; known: Known[]; shelf: ShelfRecord[];
  save: (r: ShelfRecord) => Promise<void>; now: () => number; pause: () => Promise<void>;
}
export interface Shelved { asked: number; added: number; stopped: string | null }

export async function refreshShelf(d: ShelfDeps): Promise<Shelved> {
  const out: Shelved = { asked: 0, added: 0, stopped: null };
  const keys = new Set(d.known.map((k) => k.key));
  const again = d.shelf.filter((r) => r.listed).sort((a, b) => a.askedAt.localeCompare(b.askedAt)).slice(0, RECHECK).map((r) => r.sku);
  let failures = 0;
  try {
    const fresh = pickNames(d.picks, await d.store.departments(), d.known.map((k) => k.name), new Set(d.shelf.filter((r) => r.listed || d.now() - Date.parse(r.askedAt) < SEASON_MS).map((r) => r.sku)));
    for (const sku of [...again, ...fresh]) {
      await d.pause();
      out.asked += 1;
      let listed: Listed | null;
      try { listed = await d.store.listing(sku); failures = 0; } catch (err) {
        if (err instanceof Refused || (failures += 1) >= 5) throw err;
        continue;
      }
      const keep = listed && worth(listed, keys) ? listed : null;
      await d.save({ sku, askedAt: new Date(d.now()).toISOString(), listed: keep });
      if (keep && !again.includes(sku)) out.added += 1;
    }
  } catch (err) { out.stopped = (err as Error).message; }
  return out;
}

/** One thing on the shelf, as Rupert is shown it. */
export interface Offered { sku: string; key: string; name: string; size: string | null; picture: string | null; aisle: string; tags: string[]; rating: number | null; unit: 'each' | 'lb'; price: Price }

/** Words that don't make a different thing to eat: the store's own brand, and how it is grown, packed or sold. */
const SAME = new Set([...wordsOf(STORE?.name ?? ''), 'organic', 'amore', 'family', 'pack', 'bunch', 'bag', 'bagged', 'each', 'sold', 'by', 'the', 'and', 'lb', 'oz', 'count', 'fresh', 'large', 'small', 'mini', 'brand']);
export const plainly = (name: string): string[] => [...new Set(wordsOf(name))].filter((w) => !SAME.has(w));
/** Whether the house already buys this under another name: every word that matters is in one product they know. */
function familiar(known: Iterable<string>): (name: string) => boolean {
  const house = [...known].map((n) => new Set(plainly(n)));
  return (name) => { const words = plainly(name); return house.some((h) => words.every((w) => h.has(w))); };
}

/** What a shelf product costs today, for a pound where it is weighed. Null when it isn't sold just now. Pure. */
export function shelfPrice(listed: Listed, askedAt: string, today: string, nowMs: number): { unit: 'each' | 'lb'; price: Price } | null {
  const unit = listed.product.pound ? 'lb' : 'each', at = storePrice(listed.product, unit);
  if (!at) return null;
  const on = at.nowCents < at.regularCents && (at.saleEnds === null || at.saleEnds >= today);
  return { unit, price: { nowCents: on ? at.nowCents : at.regularCents, regularCents: at.regularCents, saleEnds: on ? at.saleEnds : null, at: askedAt, dated: nowMs - Date.parse(askedAt) > FRESH_MS } };
}

/** What to show Rupert: on sale and well liked first, but never mostly one aisle. `known` is the names of what the house has
 *  bought. Pure. */
export function offer(shelf: ShelfRecord[], known: string[], today: string, nowMs: number): Offered[] {
  const has = familiar(known);
  const all = shelf.flatMap(({ sku, askedAt, listed }): (Offered & { rank: number; fresh: boolean })[] => {
    if (!listed || nowMs - Date.parse(askedAt) > OFFER_MS) return [];
    const p = listed.product, key = nameKey(p.name), at = shelfPrice(listed, askedAt, today, nowMs);
    if (!at || has(p.name)) return [];
    const { unit, price } = at, on = price.nowCents < price.regularCents;
    const liked = listed.rating !== null && listed.rating >= 4 && listed.reviews >= 5;
    return [{ sku, key, name: p.name, size: p.size, picture: p.picture, aisle: listed.aisle, tags: listed.tags, rating: listed.reviews >= 5 ? listed.rating : null, unit, price, rank: (on ? 2 : 0) + (liked ? 1 : 0), fresh: FRESH.test(listed.department) }];
  }).sort((a, b) => b.rank - a.rank || turn(a.sku + today).localeCompare(turn(b.sku + today)));
  const out: Offered[] = [], perAisle = new Map<string, number>(), names = new Set<string>();
  const room = { fresh: MAX_FRESH, other: MAX_OTHER };
  for (const { rank: _, fresh, ...o } of all) {
    const n = perAisle.get(o.aisle) ?? 0, share = fresh ? 'fresh' : 'other';
    if (!room[share] || n >= MAX_PER_AISLE || names.has(o.key)) continue;
    room[share] -= 1;
    perAisle.set(o.aisle, n + 1); names.add(o.key); out.push(o);
  }
  return out;
}
