// The daily price check: every product the house buys, asked of the store one at a time. The first time it sees a product
// it finds which listing is the same one; after that it asks by number. Whatever goes wrong, what was known before stands.
import { candidates, catalogueOf, wordsOf, type Catalogue } from './words';
import { storePrice, type Known } from './price';
import type { StoreRecord } from './store';
import { Refused, type Store, type StoreProduct } from './kind';

/** Between questions, so the store is asked no faster than a person clicks. */
const PAUSE_MS = 1_500;
export const politely = (): Promise<void> => new Promise((r) => { setTimeout(r, PAUSE_MS); });
/** Questions in one run: all this house buys, and room to find new products. */
const MAX_ASKED = 600;
/** Listings to look at for one product. */
const MAX_CANDIDATES = 8;
/** How long to leave a product that had no listing before looking again. */
const SEEK_AGAIN_MS = 30 * 24 * 3_600_000;
/** The most a product's price is taken to have moved since the house bought it. */
const MAX_DRIFT = 1.4;
/** This many failures running and the store is taken to be down. */
const MAX_FAILURES = 5;

/** Which of these is the product the house buys. The same name at a price it has paid is sure. A listing that says more
 *  ("Rao's Homemade" for "Rao's") needs the price too. Two of the same name at other prices are left alone: the wrong size
 *  would show the wrong price. Pure. */
export function sameProduct(known: Pick<Known, 'name' | 'unit' | 'prices'>, found: StoreProduct[]): StoreProduct | null {
  const mine = new Set(wordsOf(known.name));
  const has = (p: StoreProduct): Set<string> => new Set(wordsOf(p.name));
  const exact = found.filter((p) => has(p).size === mine.size && [...mine].every((w) => has(p).has(w)));
  const fuller = found.filter((p) => [...mine].every((w) => has(p).has(w)));
  const paid = (p: StoreProduct): boolean => known.prices.includes(storePrice(p, known.unit)?.regularCents ?? -1);
  const only = exact.length === 1 ? exact[0]! : null, cents = storePrice(only, known.unit)?.regularCents;
  // Prices drift; one far from any paid is another size under the same name.
  const near = cents === undefined || !known.prices.length || known.prices.some((p) => cents < p * MAX_DRIFT && cents > p / MAX_DRIFT);
  return exact.find(paid) ?? fuller.find(paid) ?? (near ? only : null);
}

export interface RefreshDeps {
  store: Pick<Store, 'product' | 'departments'>; products: Known[]; records: Map<string, StoreRecord>;
  save: (r: StoreRecord) => Promise<void>;
  now: () => number; pause?: () => Promise<void>;
}
export interface Refreshed { asked: number; priced: number; unmatched: number; stopped: string | null }

export async function refreshPrices(d: RefreshDeps): Promise<Refreshed> {
  const out: Refreshed = { asked: 0, priced: 0, unmatched: 0, stopped: null };
  const pause = d.pause ?? politely;
  let failures = 0;
  const ask = async (sku: string): Promise<StoreProduct | null> => {
    if (out.asked >= MAX_ASKED) throw new Refused('enough asked for one run');
    if (out.asked) await pause();
    out.asked += 1;
    try {
      const p = await d.store.product(sku);
      failures = 0;
      return p;
    } catch (err) {
      failures += 1;
      throw err instanceof Refused || failures < MAX_FAILURES ? err : new Refused(`it failed ${failures} times running: ${(err as Error).message}`);
    }
  };
  const iso = (): string => new Date(d.now()).toISOString();
  let catalogue: Catalogue | undefined;
  const find = async (k: Known): Promise<StoreProduct | null> => {
    catalogue ??= catalogueOf((await d.store.departments()).flatMap((x) => x.addresses));
    const found: StoreProduct[] = [];
    for (const sku of candidates(catalogue, k.name, MAX_CANDIDATES)) {
      const p = await ask(sku);
      if (p) found.push(p);
      // Stop at the same name and a price paid; anything less may be beaten by the next listing.
      const sure = sameProduct(k, found);
      if (sure && k.prices.includes(storePrice(sure, k.unit)?.regularCents ?? -1) && wordsOf(sure.name).length === wordsOf(k.name).length) break;
    }
    return sameProduct(k, found);
  };

  // The longest unchecked first, so a run that stops early is made up by the next.
  const at = (k: Known): string => d.records.get(k.key)?.checkedAt ?? '';
  try {
    for (const k of [...d.products].sort((a, b) => at(a).localeCompare(at(b)) || a.key.localeCompare(b.key))) {
      const r = d.records.get(k.key);
      try {
        if (r?.sku) {
          const product = await ask(r.sku);
          await d.save({ ...r, checkedAt: iso(), product });
          if (storePrice(product, k.unit)) out.priced += 1;
        } else if (!r?.soughtAt || d.now() - Date.parse(r.soughtAt) > SEEK_AGAIN_MS) {
          const product = await find(k);
          await d.save({ key: k.key, sku: product?.sku ?? null, soughtAt: iso(), checkedAt: product ? iso() : null, product });
          if (storePrice(product, k.unit)) out.priced += 1;
          if (!product) out.unmatched += 1;
        } else out.unmatched += 1;
      } catch (err) {
        if (err instanceof Refused || !catalogue && !r?.sku) throw err;   // refused, or its product list can't be read
      }
    }
  } catch (err) { out.stopped = (err as Error).message; }
  return out;
}
