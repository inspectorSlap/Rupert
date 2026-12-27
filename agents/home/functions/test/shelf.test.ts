// Things the house has never bought, on a fake store. Every product here is made up.
import { describe, expect, it, vi } from 'vitest';
import type { Known } from '../src/prices/price';
import { offer, pickNames, refreshShelf, type ShelfRecord } from '../src/prices/shelf';
import { Refused, type Listed } from '../src/prices/kind';
import { address, GREENGROCER } from './helpers/greengrocer';

vi.mock('../src/prices/stores', async () => ({ STORE: (await import('./helpers/greengrocer')).GREENGROCER }));

const PRODUCE = '10', GROCERY = '20';
const listed = (sku: string, name: string, over: Partial<Listed> = {}, cents = 500, now = cents): Listed => ({
  product: { sku, name, size: '1 lb', picture: null, pound: null, each: { regularCents: cents, nowCents: now, saleEnds: now < cents ? '2026-12-20' : null } },
  department: 'Produce & Floral', aisle: 'Fruit', shelf: 'Citrus', tags: [], rating: null, reviews: 0, alcohol: false, ...over,
});
const NOW = Date.parse('2026-12-13T10:00:00Z');
const record = (sku: string, l: Listed | null, daysAgo = 1): ShelfRecord => ({ sku, askedAt: new Date(NOW - daysAgo * 86_400_000).toISOString(), listed: l });
const known = (name: string): Known => ({ key: name.toLowerCase(), name, unit: 'each', bought: '2026-12-01', prices: [], last: null });

describe('picking names', () => {
  it('takes a few from each department, never all of it, and none twice', () => {
    const produce = { key: PRODUCE, addresses: Array.from({ length: 50 }, (_, n) => address(String(n), `Fruit${n}-Fresh`)) };
    const first = pickNames(GREENGROCER.picks, [produce, { key: '30', addresses: [address('900', 'Red-Wine')] }], [], new Set());
    expect(first).toHaveLength(12);
    expect(first).not.toContain('900');
    const next = pickNames(GREENGROCER.picks, [produce], [], new Set(first));
    expect(next.filter((s) => first.includes(s))).toEqual([]);
  });

  it('leaves out flowers, and what the house already buys', () => {
    const names = [address('1', 'Orchid-White'), address('2', 'Plum-Jam'), address('3', 'Plum-Jam-Spiced'), 'https://greengrocer.test/shop/product/4'];
    expect(pickNames(GREENGROCER.picks, [{ key: PRODUCE, addresses: names }], ['Acme Plum Jam'], new Set())).toEqual(['3']);
  });

  it('leans to what they like where the names run to thousands', () => {
    const names = Array.from({ length: 40 }, (_, n) => address(String(n), `Thing${n}-Other`));
    const picked = pickNames(GREENGROCER.picks, [{ key: GROCERY, addresses: [...names, address('77', 'Lime-Tortilla-Chips')] }], ['Acme Tortilla Chips', 'Corn Tortilla Chips'], new Set());
    expect(picked[0]).toBe('77');
  });
});

describe('the daily shelf', () => {
  const run = async (answers: Record<string, Listed | Error | null>, shelf: ShelfRecord[], names: string[]) => {
    const saved = new Map<string, ShelfRecord>(); const asked: string[] = [];
    const out = await refreshShelf({ picks: GREENGROCER.picks,
      store: { departments: async () => [{ key: PRODUCE, addresses: names }], listing: async (sku) => { asked.push(sku); const a = answers[sku]; if (a instanceof Error) throw a; return a ?? null; } },
      known: [known('Plums')], shelf, save: async (r) => { saved.set(r.sku, r); }, now: () => NOW, pause: async () => {},
    });
    return { out, saved, asked };
  };

  it('keeps what is worth offering and remembers the rest, so it is not asked again', async () => {
    const answers = { 1: listed('1', 'Kiwis'), 2: null, 3: listed('3', 'Plums'), 4: listed('4', 'Fern', { aisle: 'Floral' }), 5: listed('5', 'Ale', { alcohol: true }) };
    const r = await run(answers, [], ['1', '2', '3', '4', '5'].map((n) => address(n, `Name${n}`)));
    expect([...r.saved.values()].filter((x) => x.listed).map((x) => x.sku)).toEqual(['1']);
    expect(r.saved.size).toBe(5);
    expect(r.out).toEqual({ asked: 5, added: 1, stopped: null });
  });

  it('looks again after a season at what it passed over', async () => {
    expect((await run({ 9: listed('9', 'Kiwis') }, [record('9', null, 89)], [address('9', 'Kiwis')])).asked).toEqual([]);
    expect((await run({ 9: listed('9', 'Kiwis') }, [record('9', null, 91)], [address('9', 'Kiwis')])).saved.get('9')?.listed?.product.name).toBe('Kiwis');
  });

  it('asks again about what is on the shelf, the longest unchecked first, and stops at a refusal', async () => {
    const r = await run({ 1: listed('1', 'Kiwis'), 2: new Refused('no') }, [record('2', listed('2', 'Dates'), 2), record('1', listed('1', 'Kiwis'), 3), record('9', null, 9)], [address('5', 'New')]);
    expect(r.asked).toEqual(['1', '2']);
    expect(r.out.stopped).toBe('no');
  });
});

describe('what Rupert is offered', () => {
  const names = (shelf: ShelfRecord[], house: string[] = []) => offer(shelf, house, '2026-12-13', NOW).map((o) => o.name);

  it('puts sales and what shoppers like first', () => {
    expect(names([record('1', listed('1', 'Plain')), record('2', listed('2', 'Liked', { rating: 4.6, reviews: 20 })), record('3', listed('3', 'Sale', {}, 500, 400))])).toEqual(['Sale', 'Liked', 'Plain']);
  });

  it('leaves out old prices, what the house has since bought, and more than a few of one aisle', () => {
    expect(names([record('1', listed('1', 'Old'), 8), record('2', listed('2', 'Plums')), record('3', null)], ['Plums'])).toEqual([]);
    expect(names(Array.from({ length: 9 }, (_, n) => record(String(n), listed(String(n), `Fruit ${n}`))))).toHaveLength(6);
  });

  it('does not call new what the house buys under another name', () => {
    const shelf = [['1', 'Yams (Sweet Potatoes)'], ['2', 'Organic Grape Tomatoes'], ['3', 'Pink Apple'], ['4', 'Acme Cheddar Macaroni']].map(([sku, name]) => record(sku!, listed(sku!, name!)));
    expect(names(shelf, ['Greengrocer Yams (Sweet Potatoes)', 'Greengrocer Tomatoes, Grape', 'Pink Apples, Bagged', 'Acme Cheddar'])).toEqual(['Acme Cheddar Macaroni']);
  });

  it('keeps room for fresh food beside everything on sale', () => {
    const snacks = Array.from({ length: 60 }, (_, n) => record(`1${n}`, listed(`1${n}`, `Snack ${n}`, { department: 'Grocery', aisle: `Aisle ${n % 20}` }, 500, 400)));
    const all = names([...snacks, record('1', listed('1', 'Kiwis')), record('2', listed('2', 'Cod', { department: 'Seafood', aisle: 'Fish' }))]);
    expect(all).toHaveLength(34);
    expect(all.slice(-2).sort()).toEqual(['Cod', 'Kiwis']);
  });

  it('gives a sale that is over at its regular price, and a pound price for what is weighed', () => {
    const over = listed('1', 'Kiwis', {}, 500, 400);
    over.product.each!.saleEnds = '2026-12-12';
    const weighed = listed('2', 'Cod');
    weighed.product.pound = { regularCents: 1200, nowCents: 1200, saleEnds: null };
    const [a, b] = [offer([record('1', over)], [], '2026-12-13', NOW)[0]!, offer([record('2', weighed, 3)], [], '2026-12-13', NOW)[0]!];
    expect(a.price).toMatchObject({ nowCents: 500, saleEnds: null, dated: false });
    expect(b).toMatchObject({ unit: 'lb', price: { nowCents: 1200, dated: true } });
  });
});
