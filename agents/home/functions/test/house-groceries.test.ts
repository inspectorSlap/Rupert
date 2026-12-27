// The house's own validator decides whether our groceries schemas are right, and what we project must pass it. Every product and
// price here is made up.
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChangeSchema, ChangesSchema, OrdersSchema, stateSchemaFor, type Change } from '../src/contracts/house-groceries-v1';
import { FindingsSchema } from '../src/groceries/findings';
import { itemId, lineId, pastOrders, productId, project, type FeedInputs } from '../src/groceries/feed';
import { heldMatches } from '../src/groceries/looks';
import { rowId, type Asked, type CartDoc, EMPTY } from '../src/groceries/cart';
import { Timestamp } from 'firebase-admin/firestore';
import { PlanSchema, type Plan } from '../src/groceries/plan-shape';
import { openSuggestion, type Shop } from '../src/groceries/shop';
import { handleHouse, type HouseRequest } from '../src/house/handler';
import type { ShelfRecord } from '../src/prices/shelf';
import { OrderSchema } from '../src/shopping/history';
import { GREENGROCER, picture } from './helpers/greengrocer';

vi.mock('../src/prices/stores', async () => ({ STORE: (await import('./helpers/greengrocer')).GREENGROCER }));

const StateSchema = stateSchemaFor(GREENGROCER.pictures);
const DIR = join(__dirname, 'fixtures/house-groceries');
const EXAMPLES = JSON.parse(readFileSync(join(DIR, 'examples.json'), 'utf8')) as { state: any; changes: any; orders: any };
const PY = `
import sys, json
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import validate as v
STORE = [v.Pictures('${GREENGROCER.pictures.host}', '${GREENGROCER.pictures.path}')] if sys.argv[2] == 'state' else []
out = []
for raw in json.load(sys.stdin):
    try:
        getattr(v, sys.argv[2])(raw.encode('utf-8', 'surrogatepass'), *STORE); out.append('ok')
    except v.Invalid as e:
        out.append(e.code)
print(json.dumps(out))
`;
/** The letter and each change in it, which the endpoint reads apart. */
const Letter = { safeParse: (x: unknown) => { const r = ChangesSchema.safeParse(x); return { success: r.success && r.data.changes.every((c) => ChangeSchema.safeParse(c).success) }; } };
const house = (what: 'state' | 'changes' | 'orders', values: unknown[]): string[] =>
  JSON.parse(execFileSync('python3', ['-c', PY, DIR, what], { input: JSON.stringify(values.map((x) => JSON.stringify(x))), encoding: 'utf8', maxBuffer: 1e8 }));
const set = (value: any, path: (string | number)[], to: unknown): any => {
  const copy = structuredClone(value); let at = copy;
  for (const p of path.slice(0, -1)) at = at[p];
  const last = path.at(-1)!;
  if (to === undefined) delete at[last]; else at[last] = to;
  return copy;
};
const paths = (value: any, most: number, at: (string | number)[] = []): (string | number)[][] =>
  value === null || typeof value !== 'object' ? [] : (Array.isArray(value) ? [...value.keys()].slice(0, most) : Object.keys(value)).flatMap((k: string | number) => [[...at, k], ...paths(value[k], most, [...at, k])]);

describe('house-groceries-v1 agrees with the house', () => {
  it('on its examples', () => {
    expect([StateSchema, Letter, OrdersSchema].map((s, i) => s.safeParse([EXAMPLES.state, EXAMPLES.changes, EXAMPLES.orders][i]).success)).toEqual([true, true, true]);
    expect([...house('state', [EXAMPLES.state]), ...house('changes', [EXAMPLES.changes]), ...house('orders', [EXAMPLES.orders])]).toEqual(['ok', 'ok', 'ok']);
  });

  it('on every field dropped, replaced or added, one at a time', () => {
    const wrong = [undefined, null, true, -1, 0, 0.1, 1.5, 1.25, 7, 1000, '', 'x', ' x', 'a\u0007b', 'two\nlines', 'x'.repeat(201), '2026-02-30', '2026-12-26', '2026-12-06T24:00:00Z', '2026-12-13T23:10:00Z', 'pnobody', [], {}];
    // One of each list in the state; every kind of change.
    for (const [what, value, schema, most] of [['state', EXAMPLES.state, StateSchema, 1], ['changes', EXAMPLES.changes, Letter, 9], ['orders', EXAMPLES.orders, OrdersSchema, 2]] as const) {
      const all = paths(value, most);
      const cases = [...all.flatMap((p) => wrong.map((w) => set(value, p, w))), ...all.map((p) => p.slice(0, -1)).map((p) => set(value, [...p, 'extra'], 1))];
      const theirs = house(what, cases);
      const apart = cases.flatMap((c, i) => (schema.safeParse(c).success === (theirs[i] === 'ok') ? [] : [[theirs[i], JSON.stringify(c).slice(0, 200)]]));
      expect(cases.length).toBeGreaterThan(300);
      expect(apart).toEqual([]);
    }
  });
});

const NOW = Date.parse('2026-12-13T15:00:00Z'), DAY = '2026-12-19';
const sold = (sku: string, name: string, cents: number, now = cents) => ({ sku, name, size: '12 ounce', picture: picture(sku), pound: null, each: { regularCents: cents, nowCents: now, saleEnds: now < cents ? '2026-12-26' : null } });
const bought = (name: string, unit = 'each') => ({ name, productId: null, quantity: 1, unit, paidCents: 400, regularCents: null });
const item = (name: string, over: object = {}): Plan['items'][number] => PlanSchema.shape.items.element.parse({
  key: name.toLowerCase(), name, from: 'script', likely: 'probably', why: null, kind: null, evidence: [], quantity: 2, unit: 'each', usualCents: 400, bestCents: 350, shortLife: null, checkFirst: false, buyAhead: null, ...over,
});
const shelf: ShelfRecord[] = [{ sku: '71', askedAt: '2026-12-13T10:00:00Z', listed: { product: sold('71', 'Gold Kiwis', 500, 400), department: 'Produce & Floral', aisle: 'Fruit', shelf: '', tags: [], rating: null, reviews: 0, alcohol: false } }];
const PLAN = [
  item('Acme Rice, White', { buyAhead: { quantity: 5, weeks: 4 } }), item('Pears', { unit: 'lb', quantity: 1.3, shortLife: { keepsDays: 4, instead: 'Acme Rice, Brown' } }),
  item('Tea', { likely: 'maybe', checkFirst: true }), item('Oats', { checkFirst: true }), item('Gold Kiwis', { sku: '71', from: 'rupert', kind: 'idea', likely: 'low', why: 'They like fruit.', quantity: 1 }), item('Salt'),
];
const inputs = (over: Partial<FeedInputs> = {}): FeedInputs => ({
  orders: [OrderSchema.parse({ source: 'other', ref: '1', store: 'S', day: '2026-12-09', deliveredAt: null, items: [bought('Acme Rice, White'), bought('Acme Rice, Brown'), bought('Pears', 'lb'), bought('Tea'), bought('Oats'), bought('Salt')] })],
  store: new Map([['acme rice white', { key: 'acme rice white', sku: '11', soughtAt: null, checkedAt: '2026-12-13T10:00:00Z', product: sold('11', 'Acme Rice, White', 450, 300) }]]),
  shelf, findings: null, shop: null, list: [], looks: [], nowMs: NOW, cart: { cart: null, changes: [] },
  plan: { day: DAY, hash: 'h', status: 'done', startedAt: {} as never, plan: PlanSchema.parse({ headline: 'Rice​  first.', items: PLAN.map((i) => ({ ...i, key: i.name.toLowerCase().replace(',', '') })), notes: [], leftOut: [] }) },
  ...over,
});
const shopOf = (day: string, edits: Shop['edits']): Shop => ({ day, listed: true, edits, declined: null, movedIds: {} });
const taken = (x: FeedInputs) => {
  const feed = project(x), state = { ...feed.state, revision: 1, at: '2026-12-13T15:00:00Z', orders: feed.past.length ? 1 : null };
  expect(StateSchema.safeParse(state).error?.issues ?? []).toEqual([]);
  expect(house('state', [state])).toEqual(['ok']);
  return feed;
};
const named = (feed: ReturnType<typeof project>, name: string) => feed.state.plan!.items.find((i) => i.name === name)!;

describe('what the tablet is told', () => {
  it('sorts the plan into its sections and ticks all but the maybes and the new', () => {
    const feed = taken(inputs());
    expect(feed.state.plan).toMatchObject({ day: DAY, state: 'ready', headline: 'Rice first.', listed: false });
    expect(feed.state.plan!.items.map((i) => [i.section, i.name, i.in, i.new])).toEqual([
      ['check', 'Oats', true, false], ['fresh', 'Pears', true, false], ['ahead', 'Acme Rice, White', true, false], ['usual', 'Salt', true, false], ['adds', 'Gold Kiwis', false, true], ['maybe', 'Tea', false, false],
    ]);
    expect(named(feed, 'Acme Rice, White')).toMatchObject({ quantity: 5, weeks: 4 });
    expect(named(feed, 'Pears')).toMatchObject({ quantity: 1.3, unit: 'lb', keepsDays: 4, swap: productId('acme rice brown') });
  });

  it("gives the store's price, sale and picture, and an old price as dated with no price beside it", () => {
    const { state } = taken(inputs()), of = (name: string) => state.products.find((p) => p.name === name);
    expect(of('Acme Rice, White')).toMatchObject({ nowCents: 300, regularCents: 450, saleEnds: '2026-12-26', dated: false, picture: picture('11'), size: '12 ounce', lastBought: '2026-12-09' });
    expect(of('Pears')).toMatchObject({ nowCents: 400, nowAt: '2026-12-09T00:00:00Z', dated: true, regularCents: null, saleEnds: null, picture: null });
    expect(of('Gold Kiwis')).toMatchObject({ nowCents: 400, regularCents: 500, lastBought: null, kin: [] });
    expect(of('Acme Rice, White')!.kin).toEqual([productId('acme rice brown')]);
  });

  it('keeps what a person set, for that shop only', () => {
    const edits = { [itemId(DAY, 'salt')]: { in: false, quantity: 7 }, [itemId(DAY, 'tea')]: { in: true }, [itemId(DAY, 'pears')]: { product: 'acme rice brown' } };
    const feed = taken(inputs({ shop: shopOf(DAY, edits) }));
    expect(feed.state.plan!.listed).toBe(true);
    expect(named(feed, 'Salt')).toMatchObject({ in: false, quantity: 7 });
    expect(named(feed, 'Tea').in).toBe(true);
    // Swapped: another product, sold by the piece, so one of it and none of the pears' advice.
    expect(named(feed, 'Acme Rice, Brown')).toMatchObject({ id: itemId(DAY, 'pears'), quantity: 1, unit: 'each', keepsDays: null, swap: null });
    expect(named(project(inputs({ shop: shopOf('2026-12-12', edits) })), 'Salt').in).toBe(true);
  });

  it('shows the last plan while the next is made, and none for a shop that is past or was never planned', () => {
    const plan = inputs().plan!;
    expect(taken(inputs({ plan: { ...plan, status: 'running' } })).state.plan).toMatchObject({ state: 'making', headline: 'Rice first.' });
    expect(taken(inputs({ plan: { ...plan, status: 'running', plan: undefined } })).state.plan).toMatchObject({ state: 'making', headline: null, items: [] });
    for (const p of [null, { ...plan, day: '2026-12-12' }, { ...plan, status: 'failed' as const, plan: undefined }]) expect(taken(inputs({ plan: p })).state.plan).toBeNull();
  });

  it('says when things are needed, and ticks what waits for a sale only once it is on sale', () => {
    const plan = inputs().plan!, when = (name: string, over: object) => ({ name, ...over });
    const items = plan.plan!.items.map((i) => ({ ...i,
      ...(i.name === 'Salt' ? { waitForSale: true, whenWhy: 'There is some left.' } : {}), ...(i.name === 'Acme Rice, White' ? { waitForSale: true, whenWhy: 'It keeps.' } : {}), ...(i.name === 'Oats' ? { neededBy: '2026-12-16', whenWhy: 'Almost  out.' } : {}) }));
    const list = [when('Candles', { neededBy: '2026-12-17', whenWhy: 'A birthday.' }), when('Gold Kiwis', { whenWhy: 'It can wait.' })];
    const line = (name: string) => ({ name, productId: null, quantity: 1, unit: null, store: null, state: 'needed' as const, addedAt: '2026-12-13T12:00:00Z', changedAt: '2026-12-13T12:00:00Z' });
    const x = inputs({ plan: { ...plan, plan: PlanSchema.parse({ ...plan.plan!, items, list }) }, list: [line('Candles'), line('gold kiwis'), line('oats'), line('Tape')] });
    const feed = taken(x), said = (o: object) => { const { by, wait, whenWhy } = o as { by: unknown; wait: unknown; whenWhy: unknown }; return [by, wait, whenWhy]; };
    expect([named(feed, 'Salt').in, ...said(named(feed, 'Salt'))]).toEqual([false, null, true, 'There is some left.']);
    expect([named(feed, 'Acme Rice, White').in, named(feed, 'Acme Rice, White').wait]).toEqual([true, true]);
    expect([named(feed, 'Oats').in, ...said(named(feed, 'Oats'))]).toEqual([true, '2026-12-16', false, 'Almost out.']);
    expect(feed.state.list.map(said)).toEqual([['2026-12-17', false, 'A birthday.'], [null, false, null], ['2026-12-16', false, 'Almost out.'], [null, false, null]]);
    // Ticked by a person, or swapped for another product, it no longer waits.
    expect(named(taken({ ...x, shop: shopOf(DAY, { [itemId(DAY, 'salt')]: { in: true } }) }), 'Salt')).toMatchObject({ in: true, wait: true });
    expect(named(taken({ ...x, shop: shopOf(DAY, { [itemId(DAY, 'acme rice white')]: { product: 'acme rice brown' } }) }), 'Acme Rice, Brown')).toMatchObject({ in: true, wait: false, whenWhy: null });
  });

  it('passes on a suggested day until a person has answered it or it has gone by', () => {
    const plan = inputs().plan!, to = (day: string, why = 'Candles  first.') => ({ ...plan, plan: { ...plan.plan!, suggestedDay: { day, why } } });
    expect(taken(inputs({ plan: to('2026-12-17') })).state.plan!.suggest).toEqual({ day: '2026-12-17', why: 'Candles first.' });
    expect(taken(inputs({ plan: to('2026-12-17'), shop: { ...shopOf(DAY, {}), declined: { day: '2026-12-17', needs: [] } } })).state.plan!.suggest).toBeNull();
    for (const p of [to('2026-12-12'), to(DAY), to('2026-12-17', ' ')]) expect(taken(inputs({ plan: p })).state.plan!.suggest).toBeNull();
  });

  it('names for later shops the few things bought in the most weeks, and none the plan has bought ahead', () => {
    const product = (n: number, name: string, weeks_bought: number, over: object = {}) => ({
      ref: `p${n}`, name, key: name.toLowerCase().replace(',', ''), status: 'probably', score: 0.5, weeks_bought, weeks: 10, last_bought: '2026-12-09', days_since: 10, usual_gap_days: 7, quantity: 1, unit: 'each', usual_cents: 400, best_cents: 400, times_on_sale: 0, keeps: false, ...over,
    });
    const findings = FindingsSchema.parse({
      day: DAY, first_order: '2026-09-13', last_order: '2026-12-09', trips: 5, recent_orders: [], second_trips: { count: 0, items: 0, repeated: 0 }, record: { weeks: 0, levels: { probably: { planned: 0, bought: 0 }, maybe: { planned: 0, bought: 0 } }, bought_again: 0, caught: 0 },
      products: [product(1, 'Salt', 5), product(2, 'Acme Rice, White', 9), product(3, 'Pears', 8), product(4, 'Tea', 3), product(5, 'Oats', 7, { status: 'stopped' })],
    });
    const ids = (...keys: string[]) => keys.map(productId), weeks = (n: number) => { const plan = inputs().plan!; return { ...plan, plan: { ...plan.plan!, items: plan.plan!.items.map((i) => (i.buyAhead ? { ...i, buyAhead: { quantity: 5, weeks: n } } : i)) } }; };
    expect(taken(inputs({ findings })).state.later).toEqual([{ day: '2026-12-26', due: ids('pears', 'salt') }, { day: '2027-01-02', due: ids('pears', 'salt') }]);
    expect(taken(inputs({ findings, plan: weeks(2) })).state.later[1]!.due).toEqual(ids('acme rice white', 'pears', 'salt'));
    expect(taken(inputs({ findings: { ...findings, day: '2026-12-12' } })).state.later).toEqual([]);
    expect(taken(inputs({ findings, plan: null })).state.later).toEqual([]);
  });

  it('gives the past orders newest first, in the limits, with a price not known as null', () => {
    const order = (ref: string, day: string, deliveredAt: string | null = null, items = [bought('Pears', 'lb')]) => OrderSchema.parse({ source: 'other', ref, store: 'S', day, deliveredAt, items });
    const ok = (orders: ReturnType<typeof order>[]) => { const past = pastOrders(orders); expect(house('orders', [{ version: 1, revision: 1, orders: past }])).toEqual(['ok']); expect(OrdersSchema.safeParse({ version: 1, revision: 1, orders: past }).success).toBe(true); return past; };
    const past = ok([order('1', '2026-12-05'), order('2', '2026-12-09', '2026-12-09T12:00:00Z'), order('3', '2026-12-09', '2026-12-09T20:00:00Z', [bought('Salt'), { ...bought('Gift'), paidCents: null } as never])]);
    expect(past.map((o) => [o.day, o.items.map((i) => [i.name, i.paidCents])])).toEqual([['2026-12-09', [['Salt', 400], ['Gift', null]]], ['2026-12-09', [['Pears', 400]]], ['2026-12-05', [['Pears', 400]]]]);
    expect(past[2]!.items[0]).toEqual({ product: productId('pears'), name: 'Pears', quantity: 1, unit: 'lb', paidCents: 400 });
    const many = Array.from({ length: 40 }, (_, n) => order(`${n}`, '2026-12-09', null, Array.from({ length: 200 }, (_, m) => bought(`Thing ${m} ${'x'.repeat(150)}`))));
    expect(ok(many).length).toBeGreaterThan(3);
    expect(ok(Array.from({ length: 40 }, (_, n) => order(`${n}`, '2026-12-09')))).toHaveLength(30);
  });

  it('gives the list and the searches, with every product they name', () => {
    const line = (name: string, over = {}) => ({ name, productId: null, quantity: 1, unit: null, store: null, state: 'needed' as const, addedAt: '2026-12-13T12:00:00.123Z', changedAt: '2026-12-13T12:00:00.123Z', ...over });
    const look = (id: string, state: 'looking' | 'done' | 'failed', found = shelf) => ({ id: `0000000${id}-0000-4000-8000-000000000000`, text: 'kiwis', state, found });
    const { state } = taken(inputs({ plan: null, list: [line('Candles'), line('salt', { quantity: 0.04 })], looks: [look('1', 'done'), look('2', 'looking'), look('3', 'failed')] }));
    expect(state.list).toEqual([
      { id: lineId('Candles'), product: null, name: 'Candles', quantity: 1, unit: 'each', addedAt: '2026-12-13T12:00:00Z', by: null, wait: false, whenWhy: null },
      { id: lineId('salt'), product: productId('salt'), name: 'salt', quantity: 0.1, unit: 'each', addedAt: '2026-12-13T12:00:00Z', by: null, wait: false, whenWhy: null },
    ]);
    expect(state.looks.map((l) => [l.state, l.products])).toEqual([['done', [productId('gold kiwis')]], ['looking', []], ['failed', []]]);
  });

  it('stays in its limits for a house that buys a great deal', () => {
    const items = Array.from({ length: 500 }, (_, n) => bought(`Brand ${n} ${'Thing '.repeat(25)}`));
    const order = OrderSchema.parse({ source: 'other', ref: '2', store: 'S', day: '2026-12-09', deliveredAt: null, items });
    expect(taken(inputs({ orders: [...inputs().orders, order] })).state.products).toHaveLength(400);
  });
});

describe('a suggested day a person said no to', () => {
  it('stays quiet until something else becomes pressing', () => {
    const plan = (...names: string[]) => PlanSchema.parse({ headline: 'x', items: [], notes: [], leftOut: [], list: names.map((name) => ({ name, neededBy: '2026-12-17' })), suggestedDay: { day: '2026-12-17', why: 'Candles.' } });
    const no = { ...shopOf(DAY, {}), declined: { day: '2026-12-17', needs: ['Candles'] } };
    expect(openSuggestion(plan('Candles'), null)?.day).toBe('2026-12-17');
    expect(openSuggestion(plan('Candles'), no)).toBeNull();
    expect(openSuggestion(plan('Candles', 'Medicine'), no)?.day).toBe('2026-12-17');
    expect(openSuggestion(plan('Candles'), { ...no, declined: { day: '2026-12-16', needs: ['Candles'] } })?.day).toBe('2026-12-17');
  });
});

describe('a search of what we hold', () => {
  it('finds names with every word typed, the plainest first', () => {
    const r = (sku: string, name: string): ShelfRecord => ({ ...shelf[0]!, sku, listed: { ...shelf[0]!.listed!, product: sold(sku, name, 100) } });
    const held = [r('1', 'Ritz Crackers With Cheese Filling'), r('2', 'Ritz Crackers'), r('3', 'Other Crackers'), { ...r('4', 'x'), listed: null }];
    expect(heldMatches(held, 'ritz cracker').map((x) => x.sku)).toEqual(['2', '1']);
    expect(heldMatches(held, '!?')).toEqual([]);
  });
});

describe('the groceries channel', () => {
  const change = (n: number): Change => ({ id: `0000000${n}-0000-4000-8000-000000000000`, at: '2026-12-13T15:00:00Z', do: 'to_list', day: DAY });
  const deps = (over = {}) => ({
    authorize: vi.fn(async () => 'home-1' as string | null), publications: vi.fn(async () => []), groceries: vi.fn(async () => '{"version":1}'), orders: vi.fn(async () => '{"orders":[]}' as string | null),
    change: vi.fn(async (cs: Change[]) => cs.map((c) => ({ id: c.id, state: 'done' as const }))), noteContact: vi.fn(async () => undefined), ...over,
  });
  const post = (body: unknown): HouseRequest => ({ method: 'POST', path: '/groceries', authorization: 'Bearer x', body: typeof body === 'string' ? body : JSON.stringify(body) });

  it('has its own credential, and gives the feed as kept, or 304', async () => {
    const d = deps(), get: HouseRequest = { method: 'GET', path: '/groceries', authorization: 'Bearer x' };
    const r = await handleHouse(get, d);
    expect(r).toMatchObject({ status: 200, body: '{"version":1}' });
    expect(d.authorize).toHaveBeenCalledWith('Bearer x', 'groceries');
    expect((await handleHouse({ ...get, ifNoneMatch: r.headers.ETag }, deps())).status).toBe(304);
    expect(await handleHouse({ ...get, method: 'DELETE' }, d)).toMatchObject({ status: 405, headers: { Allow: 'GET, POST' } });
    expect((await handleHouse({ ...get, method: 'constructor' }, d)).status).toBe(405);
  });

  it('gives the past orders to the same credential, or 404 when there are none', async () => {
    const d = deps(), get: HouseRequest = { method: 'GET', path: '/groceries/orders', authorization: 'Bearer x' };
    const r = await handleHouse(get, d);
    expect([r.status, r.body]).toEqual([200, '{"orders":[]}']);
    expect(d.authorize).toHaveBeenCalledWith('Bearer x', 'groceries');
    expect((await handleHouse({ ...get, ifNoneMatch: r.headers.ETag }, d)).status).toBe(304);
    expect((await handleHouse(get, deps({ orders: async () => null }))).status).toBe(404);
    expect((await handleHouse({ ...get, method: 'POST' }, d)).status).toBe(405);
    expect((await handleHouse(get, deps({ authorize: async () => null }))).status).toBe(401);
  });

  it('refuses a change it does not know by itself, and acts on the others', async () => {
    const d = deps(), odd = { ...change(2), do: 'order' }, broken = { ...change(3), day: 'Friday' };
    const r = await handleHouse(post({ version: 1, changes: [change(1), odd, broken, change(4)] }), d);
    expect([r.status, JSON.parse(r.body).results.map((x: { state: string; reason?: string }) => x.reason ?? x.state)]).toEqual([200, ['done', 'invalid', 'invalid', 'done']]);
    expect(d.change).toHaveBeenCalledWith([change(1), change(4)]);
    const none = deps();
    expect((await handleHouse(post({ version: 1, changes: [odd] }), none)).status).toBe(200);
    expect(none.change).not.toHaveBeenCalled();
  });

  it('answers each change, and acts on none that is not one we know', async () => {
    const d = deps();
    const r = await handleHouse(post({ version: 1, changes: [change(1), change(2)] }), d);
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { version: 1, results: [{ id: change(1).id, state: 'done' }, { id: change(2).id, state: 'done' }] }]);
    const no = deps();
    for (const [body, status] of [['{', 400], [{ version: 1, changes: [] }, 400], [{ version: 1, changes: [{ ...change(1), id: 'x' }] }, 400], ['x'.repeat(16_385), 413]] as const) expect((await handleHouse(post(body), no)).status).toBe(status);
    expect((await handleHouse(post({ version: 1, changes: [change(1)] }), { ...no, authorize: async () => null })).status).toBe(401);
    expect(no.change).not.toHaveBeenCalled();
  });

  it('gives the cart as read, with the house\'s product where it knows it, and what tablets asked of it', () => {
    const at = '2026-12-13T14:00:00.123Z', cart: CartDoc = { ...structuredClone(EMPTY), readAt: at, state: 'read', rows: [
      { item: '501', name: 'Salt', size: '26 oz', quantity: 2, unit: 'each' }, { item: '502', name: 'Fancy  Mustard', size: 'a size far too long for the tablet', quantity: 1.25, unit: 'lb' },
    ] };
    const ask = (n: number, state: Asked['state'], over: Partial<Asked> = {}): Asked => ({ id: `00000000-0000-4000-8000-00000000000${n}`, at: `2026-12-13T13:0${n}:00Z`, row: null, item: null, product: null, key: 'tea', name: 'Tea',
      quantity: 2, unit: 'each', state, why: state === 'failed' ? 'Instacart found nothing by that name.' : null, aim: null, settledAt: state === 'waiting' ? null : '2026-12-13T14:59:00Z', expireAt: Timestamp.fromMillis(NOW) , ...over });
    const changes = [ask(1, 'replaced'), ask(2, 'done', { settledAt: '2026-12-13T10:00:00Z' }), ask(3, 'failed'), ask(4, 'sending', { row: rowId('501'), item: '501', quantity: 0 }), ask(5, 'waiting')];
    const { state } = taken(inputs({ cart: { cart, changes } }));
    expect(state.cart).toMatchObject({ readAt: '2026-12-13T14:00:00Z', state: 'read', rows: [
      { id: rowId('501'), product: productId('salt'), name: 'Salt', size: '26 oz', quantity: 2, unit: 'each' }, { id: rowId('502'), product: null, name: 'Fancy Mustard', size: null, quantity: 1.3, unit: 'lb' },
    ] });
    expect(state.cart!.pending.map((p) => [p.change.slice(-1), p.state, p.row, p.quantity, p.why])).toEqual([['3', 'failed', null, 2, 'Instacart found nothing by that name.'], ['4', 'sending', rowId('501'), 0, null], ['5', 'waiting', null, 2, null]]);
    expect(taken(inputs()).state.cart).toEqual({ readAt: null, state: 'never', rows: [], pending: [] });
    expect(taken(inputs({ cart: { cart: { ...structuredClone(EMPTY), state: 'failed' }, changes: [] } })).state.cart).toMatchObject({ readAt: null, state: 'failed', rows: [] });
  });

  it('shows the cart as it was before it emptied as the newest order, until a real order of that day or later', () => {
    const emptied = { at: '2026-12-14T09:00:00Z', day: '2026-12-14', rows: [{ item: '501', name: 'Salt', size: null, quantity: 2, unit: 'each' as const }] };
    const x = inputs({ cart: { cart: { ...structuredClone(EMPTY), readAt: '2026-12-14T10:00:00Z', state: 'read', emptied }, changes: [] } });
    const feed = taken(x), orders = OrdersSchema.parse({ version: 1, revision: 1, orders: feed.past });
    expect(house('orders', [orders])).toEqual(['ok']);
    expect(feed.past.map((o) => [o.day, o.fromCart, o.items.length])).toEqual([['2026-12-14', true, 1], ['2026-12-09', false, 6]]);
    expect(feed.past[0]!.items[0]).toEqual({ product: productId('salt'), name: 'Salt', quantity: 2, unit: 'each', paidCents: null });
    const later = OrderSchema.parse({ source: 'other', ref: '2', store: 'S', day: '2026-12-14', deliveredAt: null, items: [bought('Salt')] });
    expect(pastOrders([...x.orders, later], emptied).map((o) => o.fromCart)).toEqual([false, false]);
  });
});
