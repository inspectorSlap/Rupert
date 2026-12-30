// Life's questions to Home: who may ask, and what is answered. Every product here is made up.
import { describe, expect, it, vi } from 'vitest';
import { answerGroceries } from '../src/groceries/answer';
import { answerRecipes } from '../src/recipes/answer';
import type { Recipe } from '../src/contracts/house-recipes-v1';
import { handleSwarmSignal, type SignalRequest } from '../src/exchange/swarmSignal';
import type { HouseGroceries, HouseOrders, HouseProduct } from '../src/contracts/house-groceries-v1';

const answer = vi.fn(async () => ({ list: [] }));
const deps = { answer, secrets: async () => ['new-secret', 'old-secret'] };
const asked = (over: Partial<SignalRequest> = {}, body: object = {}): SignalRequest => ({
  method: 'POST', secret: 'new-secret', body: { commandId: 'c', type: 'HOME_QUERY', fromAgentId: 'rupert-life', payload: { ask: 'groceries' }, ...body }, ...over,
});

describe('a question from the Exchange', () => {
  it('is answered in the same call, under either webhook secret', async () => {
    expect(await handleSwarmSignal(asked(), deps)).toEqual({ status: 200, body: { ok: true, reply: { list: [] } } });
    expect((await handleSwarmSignal(asked({ secret: 'old-secret' }, { payload: { ask: 'groceries', find: ' plums ' } }), deps)).status).toBe(200);
    expect(answer).toHaveBeenLastCalledWith({ ask: 'groceries', find: 'plums' });
  });

  it('is refused without the secret, from anyone but Life, and when it is something else', async () => {
    answer.mockClear();
    for (const secret of [undefined, '', 'wrong', 'new-secret-and-more']) expect((await handleSwarmSignal(asked({ secret }), deps)).status).toBe(401);
    for (const fromAgentId of ['rupert-pm', 'rupert-otto', 'rupert-pr', '', undefined]) expect((await handleSwarmSignal(asked({}, { fromAgentId }), deps)).status).toBe(403);
    expect((await handleSwarmSignal(asked({ method: 'GET' }), deps)).status).toBe(405);
    for (const over of [{ type: 'OTTO_ADMIN' }, { payload: {} }, { payload: { ask: 'lights' } }, { payload: { ask: 'groceries', add: 'plums' } }, { payload: { ask: 'groceries', find: 'x'.repeat(81) } }]) expect((await handleSwarmSignal(asked({}, over), deps)).status).toBe(400);
    expect((await handleSwarmSignal(asked({ body: undefined }), deps)).status).toBe(400);
    expect(answer).not.toHaveBeenCalled();
  });
});

const product = (id: string, name: string, over: Partial<HouseProduct> = {}): HouseProduct => ({
  id, name, size: null, usualCents: null, bestCents: null, nowCents: null, nowAt: null, dated: false, regularCents: null, saleEnds: null, picture: null, weeksBought: 0, weeks: 0, lastBought: null, kin: [], ...over,
});
const item = { section: 'usual', unit: 'each', why: null, keepsDays: null, swap: null, weeks: null, new: false, by: null, wait: false, whenWhy: null } as const;
const STATE: HouseGroceries = {
  version: 1, revision: 1, at: '2026-12-20T12:00:00Z', orders: 1, looks: [],
  products: [product('plum', 'Acme Plum Jam', { nowCents: 399, regularCents: 499, saleEnds: '2026-12-24', lastBought: '2026-12-01', weeksBought: 4 }), product('tea', 'Tea', { nowCents: 250, regularCents: 250 }), product('jam', 'Fig Jam', { nowCents: 300, dated: true })],
  plan: { day: '2026-12-22', state: 'ready', headline: 'Tea first.', listed: false, suggest: null, items: [
    { ...item, id: 'one1', product: 'tea', name: 'Tea', in: true, quantity: 2 }, { ...item, id: 'two2', product: null, name: 'Figs', in: false, quantity: 1, why: 'In season.' }] },
  list: [{ id: 'line', product: 'tea', name: 'Tea', quantity: 1, unit: 'each', addedAt: '2026-12-19T12:00:00Z', by: '2026-12-21', wait: false, whenWhy: null }],
  later: [{ day: '2026-12-29', due: ['tea'] }],
  cart: { state: 'read', readAt: '2026-12-20T11:00:00Z', rows: [{ id: 'cone', product: 'plum', name: 'Acme Plum Jam', size: '12 oz', quantity: 1, unit: 'each' }], pending: [] },
};
const PAST: HouseOrders['orders'] = [
  { id: 'otwo', day: '2026-12-08', store: 'Sample Market', fromCart: true, items: [{ product: 'tea', name: 'Tea', quantity: 1, unit: 'each', paidCents: null }] },
  { id: 'oone', day: '2026-12-01', store: 'Sample Market', fromCart: false, items: [{ product: 'plum', name: 'Acme Plum Jam', quantity: 2, unit: 'each', paidCents: 798 }] },
];

describe('the groceries, told to another agent', () => {
  it('has the list, the cart, the plan, the later shops and the last order, in names and dollars', () => {
    expect(answerGroceries(STATE, PAST)).toEqual({
      list: [{ name: 'Tea', quantity: 1, unit: 'each', addedAt: '2026-12-19T12:00:00Z', neededBy: '2026-12-21', price: 2.5 }],
      cart: { state: 'read', readAt: '2026-12-20T11:00:00Z', items: [{ name: 'Acme Plum Jam', size: '12 oz', quantity: 1, unit: 'each', price: 3.99, regularPrice: 4.99, saleEnds: '2026-12-24' }], askedOnTablets: [] },
      plan: { shoppingDay: '2026-12-22', state: 'ready', headline: 'Tea first.', putOnTheList: false, ticked: [{ name: 'Tea', quantity: 2, unit: 'each', price: 2.5 }], notTicked: [{ name: 'Figs', quantity: 1, unit: 'each', why: 'In season.' }], suggestedDay: null },
      shopsAfter: [{ day: '2026-12-29', usuallyDue: ['Tea'] }],
      lastOrder: { day: '2026-12-08', store: 'Sample Market', takenFromCartBeforeItEmptied: true, items: [{ name: 'Tea', quantity: 1, unit: 'each' }] },
    });
  });

  it('finds what shares a word with the search, the closest first, and says when nothing does', () => {
    const { found } = answerGroceries(STATE, PAST, 'plum jams');
    expect(found!.products).toEqual([{ name: 'Acme Plum Jam', price: 3.99, regularPrice: 4.99, saleEnds: '2026-12-24', lastBought: '2026-12-01', weeksBought: 4 }, { name: 'Fig Jam', price: 3, priceIsOld: true }]);
    expect(found!.bought).toEqual([{ day: '2026-12-01', name: 'Acme Plum Jam', quantity: 2, unit: 'each', paid: 7.98 }]);
    expect(answerGroceries(STATE, PAST, 'ground pork').found).toEqual({ words: 'ground pork', products: [], bought: [] });
  });

  it('answers before there is a plan, a cart or an order', () => {
    expect(answerGroceries({ ...STATE, plan: null, list: [], later: [], cart: undefined, products: [] }, [])).toEqual({ list: [], cart: null, plan: null, shopsAfter: [], lastOrder: null });
  });
});

const recipe = (n: number, name: string, ingredients: string[], over: Partial<Recipe> = {}): Recipe => ({ id: `r${String(n).padStart(16, '0')}`, rev: 1, name, serves: '', time: '', ingredients, steps: ['Mix.'], url: '', added: '2026-12-01T12:00:00Z', ...over });
const BOOK = { sentAt: '2026-12-20T12:00:00Z', recipes: [recipe(1, 'Fig Tart', ['6 figs'], { serves: 'Serves 8' }), recipe(2, 'Plum Pie', ['2 plums', '1 fig'], { url: 'https://site.example/pie' }), recipe(3, 'Rice', ['1 cup rice'])] };

describe('the recipes, told to another agent', () => {
  it('has their names, and the closest whole when asked for one', () => {
    expect(answerRecipes(BOOK)).toEqual({ lastHeardFromTheKitchen: BOOK.sentAt, howMany: 3, recipes: [{ name: 'Fig Tart', serves: 'Serves 8' }, { name: 'Plum Pie' }, { name: 'Rice' }] });
    expect(answerRecipes(BOOK, 'figs')).toMatchObject({ found: [{ name: 'Fig Tart', ingredients: ['6 figs'], steps: ['Mix.'] }, { name: 'Plum Pie', from: 'https://site.example/pie' }], alsoFound: [] });
    expect(answerRecipes(BOOK, 'ground pork')).toMatchObject({ howMany: 3, found: [], alsoFound: [] });
    expect(answerRecipes({ sentAt: null, recipes: [] })).toEqual({ lastHeardFromTheKitchen: null, howMany: 0, recipes: [] });
  });

  it('fits what the Exchange carries, however long the recipes are', () => {
    const long = Array.from({ length: 40 }, (_, n) => recipe(n, `Fig ${'é'.repeat(100)}`, ['fig'], { steps: Array(22).fill('é'.repeat(1200)), serves: 'é'.repeat(40), time: 'é'.repeat(40) }));
    const told = answerRecipes({ sentAt: null, recipes: long }, 'fig');
    expect([told.found!.length, told.alsoFound!.length]).toEqual([1, 20]);
    for (const a of [told, answerRecipes({ sentAt: null, recipes: Array.from({ length: 9 }, () => long).flat() })]) expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThan(64 * 1024);
  });
});
