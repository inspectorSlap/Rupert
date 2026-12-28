// The store's prices on a fake wire. Every product and price here is made up.
import { describe, expect, it } from 'vitest';
import { FRESH_MS, knownProducts, priceOf, type Known } from '../src/prices/price';
import { refreshPrices, sameProduct } from '../src/prices/refresh';
import type { StoreRecord } from '../src/prices/store';
import { Refused, type Store, type StoreProduct } from '../src/prices/kind';
import { candidates, catalogueOf, wordsOf } from '../src/prices/words';
import { OrderSchema } from '../src/shopping/history';
import { address } from './helpers/greengrocer';

const product = (sku: string, name: string, cents: number): StoreProduct => ({ sku, name, size: null, picture: null, pound: null, each: { regularCents: cents, nowCents: cents, saleEnds: null } });
const known = (name: string, prices: number[] = [450], over: Partial<Known> = {}): Known =>
  ({ key: name.toLowerCase(), name, unit: 'each', bought: '2026-12-01', prices, last: prices.length ? { day: '2026-12-01', cents: prices.at(-1)! } : null, ...over });
const NOW = Date.parse('2026-12-13T10:00:00Z');

describe('finding a product', () => {
  it('compares words, not case, accents, plurals or punctuation', () => {
    expect(wordsOf("Acmé's Plum-Jams, GLASS")).toEqual(['acme', 'plum', 'jam', 'glass']);
  });

  it('looks for listings that leave the brand out, the rarest words first', () => {
    const c = catalogueOf([address('1', 'Plum-Jam'), address('2', 'Plum-Jam-Family-Pack'), address('3', 'Plum-Tart'), address('4', 'Jam'), address('5', 'Grape-Jam'), 'https://greengrocer.test/shop/product/6']);
    expect(candidates(c, 'Acme Plum Jam', 9)).toEqual(['1', '4']);
    expect(candidates(c, 'plum', 9, true)).toEqual(['1', '3', '2']);
  });

  it('is sure of the same name at a price paid, and of a fuller name only with it', () => {
    const k = known('Acme Plum Jam', [450]);
    expect(sameProduct(k, [product('1', 'Acme Plum Jam', 900), product('2', 'Acme Plum Jam', 450)])?.sku).toBe('2');
    expect(sameProduct(k, [product('3', 'Acme Homemade Plum Jam', 450)])?.sku).toBe('3');
    expect(sameProduct(k, [product('3', 'Acme Homemade Plum Jam', 451)])).toBeNull();
    expect(sameProduct(k, [product('4', 'Other Plum Jam', 450)])).toBeNull();
  });

  it('takes the only one of its name at a new price, but never guesses between two', () => {
    const k = known('Acme Plum Jam', [450]);
    expect(sameProduct(k, [product('1', 'Acme Plum Jam', 500)])?.sku).toBe('1');
    expect(sameProduct(k, [product('1', 'Acme Plum Jam', 500), product('2', 'Acme Plum Jam', 900)])).toBeNull();
  });

  it('takes a price far from any paid for another size', () => {
    const k = known('Acme Plum Jam', [229]);
    expect(sameProduct(k, [product('1', 'Acme Plum Jam', 379)])).toBeNull();
    expect(sameProduct(k, [product('1', 'Acme Plum Jam', 279)])?.sku).toBe('1');
    expect(sameProduct(known('Acme Plum Jam', []), [product('1', 'Acme Plum Jam', 379)])?.sku).toBe('1');
  });
});

describe('the price shown', () => {
  const checked = (hoursAgo: number, each: StoreProduct['each'] = { regularCents: 500, nowCents: 400, saleEnds: '2026-12-26' }) =>
    ({ checkedAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(), product: { ...product('1', 'Jam', 1), each } });
  const of = (c: Parameters<typeof priceOf>[1], k = known('Jam')) => priceOf(k, c, '2026-12-13', NOW);

  it("is the store's when it was checked lately", () => {
    expect(of(checked(1))).toMatchObject({ nowCents: 400, regularCents: 500, saleEnds: '2026-12-26', dated: false });
  });

  it('is the last one paid, marked dated, when the store has none', () => {
    for (const c of [undefined, checked(1, null), { checkedAt: null, product: null }]) expect(of(c)).toEqual({ nowCents: 450, regularCents: 450, saleEnds: null, at: '2026-12-01T05:00:00.000Z', dated: true });
  });

  it('is marked dated when the check is old, and the newer of the two is used', () => {
    expect(of(checked(FRESH_MS / 3_600_000 + 1))).toMatchObject({ nowCents: 400, dated: true });
    expect(of(checked(24 * 20))).toMatchObject({ nowCents: 450, dated: true });
  });

  it('drops a sale that is over, and is nothing when nothing is known', () => {
    expect(of(checked(1, { regularCents: 500, nowCents: 400, saleEnds: '2026-12-12' }))).toMatchObject({ nowCents: 500, saleEnds: null });
    expect(of(undefined, known('Jam', []))).toBeNull();
  });

  it('never mixes a price for one with a price for a pound', () => {
    expect(of(checked(1), known('Jam', [450], { unit: 'lb' }))).toMatchObject({ nowCents: 450, dated: true });
  });

  it('learns from orders what each product has cost, off sale, for one', () => {
    const item = (name: string, quantity: number, paidCents: number | null, regularCents: number | null = null, unit = 'each') => ({ name, productId: null, quantity, unit, paidCents, regularCents });
    const order = (day: string, ...items: object[]) => OrderSchema.parse({ source: 'other', ref: day, store: 'S', day, deliveredAt: null, items });
    const all = knownProducts([order('2026-12-08', item('JAM', 2, 800, 1000)), order('2026-12-01', item('Jam', 1, 450), item('Plums', 1.5, 300, null, 'lb'), item('Tea', 1, null))]);
    expect(all.get('jam')).toEqual({ key: 'jam', name: 'JAM', unit: 'each', bought: '2026-12-08', prices: [450, 500], last: { day: '2026-12-08', cents: 500 } });
    expect(all.get('plums')).toMatchObject({ unit: 'lb', prices: [200] });
    expect(all.get('tea')).toMatchObject({ prices: [], last: null });
  });
});

describe('the daily check', () => {
  const run = async (products: Known[], answers: Record<string, StoreProduct | Error | null>, records: StoreRecord[] = [], addresses: string[] = []) => {
    const saved = new Map<string, StoreRecord>(); const asked: string[] = [];
    const store: Pick<Store, 'product' | 'departments'> = {
      departments: async () => [{ key: '1', addresses }],
      product: async (sku) => { asked.push(sku); const a = answers[sku]; if (a instanceof Error) throw a; return a ?? null; },
    };
    const out = await refreshPrices({ store, products, records: new Map(records.map((r) => [r.key, r])), save: async (r) => { saved.set(r.key, r); }, now: () => NOW, pause: async () => {} });
    return { out, saved, asked };
  };
  const record = (key: string, sku: string | null, at = '2026-12-12T10:00:00.000Z'): StoreRecord => ({ key, sku, soughtAt: at, checkedAt: sku ? at : null, product: null });

  it('finds a new product once, then asks for it by number', async () => {
    const first = await run([known('Acme Jam')], { 7: product('7', 'Acme Jam', 450), 8: product('8', 'Acme Jam', 900) }, [], [address('7', 'Jam'), address('8', 'Jam')]);
    expect(first.asked).toEqual(['7']);
    expect(first.saved.get('acme jam')).toMatchObject({ sku: '7', product: { name: 'Acme Jam' } });
    const next = await run([known('Acme Jam')], { 7: product('7', 'Acme Jam', 475) }, [...first.saved.values()]);
    expect(next.asked).toEqual(['7']);
    expect(next.out).toEqual({ asked: 1, priced: 1, unmatched: 0, stopped: null });
  });

  it('leaves one it could not find alone for a month', async () => {
    expect((await run([known('Jam')], {}, [record('jam', null)])).asked).toEqual([]);
    expect((await run([known('Jam')], {}, [record('jam', null, '2026-11-01T00:00:00.000Z')], [address('7', 'Jam')])).asked).toEqual(['7']);
  });

  it('stops at a refusal, keeps what it has, and asks about the longest unchecked first', async () => {
    const r = await run([known('A'), known('B'), known('C')], { 1: product('1', 'A', 1), 2: new Refused('no'), 3: product('3', 'C', 1) },
      [record('a', '1', '2026-12-12T10:00:00.000Z'), record('b', '2', '2026-12-11T10:00:00.000Z'), record('c', '3', '2026-12-10T10:00:00.000Z')]);
    expect(r.asked).toEqual(['3', '2']);
    expect([...r.saved.keys()]).toEqual(['c']);
    expect(r.out.stopped).toBe('no');
  });

  it('goes past one failure and gives up after several running', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const records = names.map((n, i) => record(n, String(i)));
    const bad = new Error('HTTP 500');
    expect((await run(names.map((n) => known(n)), { 0: bad, 1: product('1', 'b', 1) }, records)).saved.has('b')).toBe(true);
    const down = await run(names.map((n) => known(n)), Object.fromEntries(names.map((_, i) => [i, bad])), records);
    expect(down.asked).toHaveLength(5);
    expect(down.saved.size).toBe(0);
    expect(down.out.stopped).toContain('5 times running');
  });
});
