// Finding a product among the store's names. The house's names come from the store (through Instacart) with the brand in
// front, so the words nearly always agree; rare words count for more than common ones. Pure.

/** A name as its words: no case, accents or punctuation, and a plural is its singular. */
export const wordsOf = (name: string): string[] =>
  (name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’*]/g, '').match(/[a-z0-9]+/g) ?? [])
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

/** How many of the wanted words a text has. */
export const sharedWords = (text: string, want: ReadonlySet<string>): number => new Set(wordsOf(text).filter((w) => want.has(w))).size;

export interface Listing { sku: string; words: Set<string> }
export interface Catalogue { listings: Listing[]; weight: (word: string) => number; holding: Map<string, number[]> }

/** The store's product addresses, as a catalogue: `.../shop/product/{sku}-{name}`. One without a name can't be found. */
export function catalogueOf(addresses: string[]): Catalogue {
  const listings: Listing[] = [];
  for (const a of addresses) {
    const m = /\/shop\/product\/(\d+)-(.+)$/.exec(a.trim());
    const words = m && new Set(wordsOf(m[2]!.replace(/-/g, ' ')));
    if (m && words?.size) listings.push({ sku: m[1]!, words });
  }
  const holding = new Map<string, number[]>();
  listings.forEach((l, n) => {
    for (const w of l.words) {
      const had = holding.get(w);
      if (had) had.push(n); else holding.set(w, [n]);
    }
  });
  return { listings, holding, weight: (w) => Math.log((listings.length + 1) / ((holding.get(w)?.length ?? 0) + 1)) + 0.1 };
}

/** The listings most like this name, best first. Most of a listing's words must be in the name, as the listing leaves the
 *  brand out; `loose` drops that, for a person's search. */
export function candidates(c: Catalogue, name: string, most: number, loose = false): string[] {
  const want = new Set(wordsOf(name));
  const sum = (words: Iterable<string>): number => [...words].reduce((n, w) => n + c.weight(w), 0);
  const whole = sum(want);
  const seen = new Set([...want].flatMap((w) => c.holding.get(w) ?? []));
  const scored: { sku: string; score: number }[] = [];
  for (const n of seen) {
    const { sku, words } = c.listings[n]!;
    const shared = [...words].filter((w) => want.has(w));
    if (loose ? shared.length < want.size : shared.length / words.size < 0.75) continue;
    scored.push({ sku, score: (2 * sum(shared)) / (whole + sum(words)) });
  }
  return scored.sort((a, b) => b.score - a.score || Number(a.sku) - Number(b.sku)).slice(0, most).map((s) => s.sku);
}

/** For a search with a brand, which the listings leave out: those with all its other words, letting go of the rarest word
 *  first until something fits. Whether one is that brand is known only from its full name, so whoever asks must check. */
export function brandless(c: Catalogue, name: string, most: number): string[] {
  const words = [...new Set(wordsOf(name))].sort((a, b) => c.weight(b) - c.weight(a));
  for (let n = 1; n < words.length; n += 1) {
    const some = candidates(c, words.slice(n).join(' '), most, true);
    if (some.length) return some;
  }
  return [];
}
