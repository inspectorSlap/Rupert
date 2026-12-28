// Rupert's weekly shop, on a fake wire. Every product here is made up.
import { beforeEach, describe, expect, it } from 'vitest';
import declared from './fixtures/contract.home.json';
import { findingsHash, FindingsSchema, type Findings, type OnList, type Product } from '../src/groceries/findings';
import { marketDigest } from '../src/groceries/market';
import { lastShop, nextShopDay } from '../src/groceries/day';
import { OrderSchema, type Order } from '../src/shopping/history';
import { describeFindings, makePlan, MODEL, NO_MARKET, PLAN_TOOL, planShop, SURFACE, type Home, type Market } from '../src/groceries/plan';
import { PlanSchema } from '../src/groceries/plan-shape';
import { itemId } from '../src/groceries/feed';
import { safeDays } from '../src/groceries/safe-days';
import { keepChosen } from '../src/groceries/run';
import type { Shop } from '../src/groceries/shop';
import type { Price } from '../src/prices/price';
import type { Offered } from '../src/prices/shelf';
import type { JudgeJobInput } from '../src/judges/job';
import { planJudges } from '../src/judges/plan';
import { runQualityJudge } from '../src/judges/quality';
import { JUDGE } from '../src/judges/rubrics/home.grocery-shopping.quality-v1';
import { anthropicModelToCanonical, HOME_KEY_CHOICE, type LensCallDeps } from '../src/platform/lens-call';
import { strictToolProblems } from '../src/platform/strict-tools';
import { fakeLens, httpFailure, lensClient, lensTypes, toolReply, type FakeLens } from './helpers/fake-lens';

const product = (n: number, name: string, status: Product['status'], over: Partial<Product> = {}): Product => ({
  ref: `p${n}`, name, key: name.toLowerCase(), status, score: status === 'few' ? null : 0.5, weeks_bought: 5, weeks: 9, last_bought: '2026-12-01', days_since: 7, usual_gap_days: 7,
  quantity: 2, unit: 'each', usual_cents: 450, best_cents: 399, times_on_sale: 1, ...over,
});
const tally = { planned: 10, bought: 6 };
const FINDINGS: Findings = FindingsSchema.parse({
  day: '2026-12-08', first_order: '2026-09-01', last_order: '2026-12-01', trips: 12,
  products: [product(1, 'Pears', 'probably', { unit: 'lb', quantity: 1.3 }), product(2, 'Rice', 'maybe'), product(3, 'Oat | Milk', 'unlikely'), product(4, 'Figs', 'few', { usual_gap_days: null })],
  recent_orders: [{ day: '2026-12-01', refs: ['p1', 'p3'] }], second_trips: { count: 3, items: 50, repeated: 9 },
  record: { weeks: 6, levels: { probably: tally, maybe: tally }, bought_again: 40, caught: 12 },
});
const why = 'Because.';
const ADD = { kind: 'need', ref: 'p3', name: 'Oat Milk', evidence: ['p3'], confidence: 'low', why };
const IDEA = { ref: 'n1', name: 'Honey', evidence: ['p4'], confidence: 'low', why };
const SHORT = { ref: 'p1', name: 'Pears', kind: 'short_life', keeps_days: 4 };
const AHEAD = { ref: 'p2', name: 'Rice', kind: 'buy_ahead', weeks: 4 };
const CHECK = { ref: 'p2', name: 'Rice', kind: 'check_first' };
const ANSWER = {
  headline: 'Pears first.', additions: [ADD], ideas: [IDEA], priorities: [], notes: [{ text: 'One shop will do.', evidence: ['p1'] }],
  tips: [SHORT, AHEAD, { ref: 'p3', name: 'Oat milk', kind: 'short_life', keeps_days: 6, instead: 'p2' }],
};
const listed = (name: string, over: Partial<OnList> = {}): OnList => ({ name, quantity: 1, unit: null, added: '2026-12-03', ...over });
const HOME: Home = { today: '2026-12-04', list: [] };
const price = (nowCents: number, regularCents = nowCents, over: Partial<Price> = {}): Price => ({ nowCents, regularCents, saleEnds: nowCents < regularCents ? '2026-12-10' : null, at: '2026-12-08T10:00:00Z', dated: false, ...over });
const offered = (sku: string, name: string, over: Partial<Offered> = {}): Offered => ({ sku, key: name.toLowerCase(), name, size: '12 ounce', picture: null, aisle: 'Fruit', tags: ['Organic'], rating: 4.5, unit: 'each', price: price(500), ...over });
const MARKET: Market = {
  prices: new Map([['pears', price(150)], ['rice', price(300, 450)], ['oat | milk', price(400, 450)], ['figs', price(450, 450, { dated: true })]]),
  shelf: [offered('71', 'Honey'), offered('72', 'Kiwis | Gold'), ...[73, 74, 75, 76].map((n) => offered(String(n), `New ${n}`))],
};
const plan = (over: object = {}, market = MARKET, home = HOME) => makePlan({ ...ANSWER, ...over }, FINDINGS, home, market);

describe('findings', () => {
  it('refuse two products with one ref, and an order naming an unknown one', () => {
    expect(() => FindingsSchema.parse({ ...FINDINGS, products: [FINDINGS.products[0], FINDINGS.products[0]], recent_orders: [] })).toThrow('share a ref');
    expect(() => FindingsSchema.parse({ ...FINDINGS, recent_orders: [{ day: '2026-12-01', refs: ['p9'] }] })).toThrow('unknown product');
  });

  it('hash the same whatever order the list is in, and differently when it changes', () => {
    const [a, b] = [listed('a'), listed('b')];
    expect(findingsHash(FINDINGS, [a, b])).toBe(findingsHash(FINDINGS, [b, a]));
    for (const other of [[], [a, b], [{ ...a, quantity: 2 }], [{ ...a, added: '2026-12-04' }]]) expect(findingsHash(FINDINGS, other)).not.toBe(findingsHash(FINDINGS, [a]));
  });

  it('say which days the shop has to cover, and read as one row per product, whose name cannot break it', () => {
    const text = describeFindings(FINDINGS, { today: '2026-12-04', list: [listed('Birthday | candles', { quantity: 2 }), listed('Rice')] });
    expect(text).toContain('Today is Friday 2026-12-04. The shop is on Tuesday 2026-12-08. The next one is on Tuesday 2026-12-15,');
    expect(text).toContain('ref | what | how many | added\nl1 | Birthday / candles | 2 | Thursday 2026-12-03\nAlso on it, and already in the shop: Rice.');
    expect(text).toContain('p3 | Oat / Milk | unlikely | 0.5 | 5 of 9 | 2026-12-01 | 7 | 7 | 2 | 4.50 | 3.99 | 1 | ');
    expect(text).toContain('p4 | Figs | few | - | 5 of 9 | 2026-12-01 | 7 | - | 2 |');
    expect(describeFindings(FINDINGS, HOME)).toContain("The family's list is empty.\n");
    expect(describeFindings(FINDINGS, { ...HOME, list: [listed('Rice')] })).toContain("The family's list: nothing more than the shop holds.\nAlso on it, and already in the shop: Rice.\n");
    expect(describeFindings(FINDINGS, HOME)).not.toContain('shelf');
  });

  it("show today's price, a sale with its last day, an old price with an asterisk, and the shelf", () => {
    const text = describeFindings(FINDINGS, HOME, MARKET);
    expect(text).toMatch(/^p1 \| Pears .* \| 1\.50$/m);
    expect(text).toMatch(/^p2 \| Rice .* \| 3\.00 sale to 2026-12-10$/m);
    expect(text).toMatch(/^p4 \| Figs .* \| 4\.50\*$/m);
    expect(text).toContain('This shop, so none is missed: p1 Pears; p2 Rice.');
    expect(text).toContain('n2 | Kiwis / Gold | Fruit | 12 ounce | 5.00 | 5.00 | 4.5 | Organic');
  });

  it('hash differently when a sale starts, and the same when only the shelf or the hour of the check changes', () => {
    const at = (m: Market) => findingsHash(FINDINGS, [], marketDigest(m));
    const later: Market = { ...MARKET, prices: new Map([...MARKET.prices].map(([k, p]) => [k, { ...p, at: '2026-12-08T11:00:00Z' }])) };
    expect(at(later)).toBe(at(MARKET));
    expect(at({ ...MARKET, shelf: [] })).toBe(at(MARKET));
    expect(at({ ...MARKET, prices: new Map([['pears', price(100, 150)]]) })).not.toBe(at(MARKET));
  });
});

describe('the plan', () => {
  it("is the script's shop, with its amounts and prices, and Rupert's advice on it", () => {
    const { items, leftOut, notes } = plan();
    expect(leftOut).toEqual([]);
    expect(items.map((i) => [i.name, i.from, i.likely])).toEqual([['Pears', 'script', 'probably'], ['Rice', 'script', 'maybe'], ['Oat | Milk', 'rupert', 'low'], ['Honey', 'rupert', 'low']]);
    expect(items[0]).toMatchObject({ quantity: 1.3, unit: 'lb', usualCents: 450, bestCents: 399, shortLife: { keepsDays: 4, instead: null }, checkFirst: false, buyAhead: null });
    // Two a week in 5 of 9 weeks is 1.1 a week; four weeks of that is 4.4, so 5.
    expect(items[1]).toMatchObject({ checkFirst: false, buyAhead: { quantity: 5, weeks: 4 }, shortLife: null });
    expect(items[2]).toMatchObject({ key: 'oat | milk', kind: 'need', why, evidence: ['Oat | Milk'], shortLife: { keepsDays: 6, instead: 'Rice' } });
    expect(items[3]).toMatchObject({ key: 'honey', sku: '71', kind: 'idea', quantity: 1, usualCents: 500 });
    expect(items.slice(0, 3).every((i) => i.sku === null)).toBe(true);
    expect(notes).toEqual([{ text: 'One shop will do.', evidence: ['Pears'] }]);
  });

  it('keeps everything the script planned when Rupert says nothing', () => {
    expect(plan({ additions: [], ideas: [], tips: [], notes: [] }).items.map((i) => i.name)).toEqual(['Pears', 'Rice']);
  });

  it('never shows the family a ref', () => {
    const p = plan({ headline: 'Get p1.', additions: [{ ...ADD, why: 'p2 (p4), n2, p99 and 1p3' }], notes: [{ text: 'See p1.', evidence: ['p1'] }] });
    expect([p.headline, p.items[2]!.why, p.notes[0]!.text]).toEqual(['Get Pears.', 'Rice (Figs), Kiwis | Gold, p99 and 1p3', 'See Pears.']);
  });

  it('leaves out additions that break a rule, and says so', () => {
    const p = plan({ tips: [], notes: [{ text: 'n', evidence: [] }], additions: [{ ...ADD, ref: 'p9' }, { ...ADD, ref: 'p1', name: 'pears' }, { ...ADD, evidence: ['p4', 'p9'] }, ADD, ADD], ideas: [{ ...IDEA, ref: 'p4' }, { ...IDEA, ref: 'n9' }, IDEA, IDEA, { ...IDEA, evidence: ['n2'] }] });
    expect(p.items.slice(2).map((i) => i.name)).toEqual(['Oat | Milk', 'Honey']);
    expect(p.leftOut).toEqual(['adding p9: it is no known product', 'adding Pears: it is already in the shop', 'adding Oat | Milk: its evidence is missing or unknown', 'adding Oat | Milk: it is already in the shop',
      'the idea of p4: it is not on the shelf', 'the idea of n9: it is not on the shelf', 'the idea of Honey: a second time', 'the idea of Honey: a second time', 'a note: its evidence is missing or unknown']);
  });

  it('leaves out tips that break a rule, and says so', () => {
    const tips = (...list: object[]) => plan({ additions: [], ideas: [], notes: [], tips: list });
    expect(tips({ ...SHORT, ref: 'p4', name: 'Figs' }, { ...SHORT, keeps_days: 7 }, { ...SHORT, keeps_days: undefined }, { ...SHORT, keeps_days: 2.5 }, { ...SHORT, instead: 'p1' }, { ...SHORT, instead: 'p9' }, SHORT, SHORT, { ...AHEAD, ref: 'p1', name: 'Pears' }).leftOut).toEqual([
      'a short_life tip for Figs: it is not in the shop', 'a short_life tip for Pears: it keeps 7 days', 'a short_life tip for Pears: it keeps an unknown number of days', 'a short_life tip for Pears: it keeps 2.5 days',
      'a short_life tip for Pears: its replacement is unknown', 'a short_life tip for Pears: its replacement is unknown', 'a short_life tip for Pears: a second one of its kind', "a buy_ahead tip for Pears: it won't last the week",
    ]);
    expect(tips({ ...AHEAD, weeks: 1 }, { ...AHEAD, weeks: 13 }, { ...AHEAD, weeks: undefined }, AHEAD, AHEAD, { ...SHORT, ref: 'p2', name: 'Rice' }, CHECK, CHECK, { ...AHEAD, ref: 'p1', name: 'Pears' }).leftOut).toEqual([
      'a buy_ahead tip for Rice: it is for 1 weeks', 'a buy_ahead tip for Rice: it is for 13 weeks', 'a buy_ahead tip for Rice: it is for an unknown number of weeks', 'a buy_ahead tip for Rice: a second one of its kind',
      'a short_life tip for Rice: it is also to be bought ahead', 'a check_first tip for Rice: a second one of its kind', 'a buy_ahead tip for Pears: it is sold by weight', 'a check_first tip for Rice: it is also to be bought ahead',
    ]);
  });

  it('leaves what keeps to Rupert: no list of ours says it, to him or over him', () => {
    const named = { ...FINDINGS, products: FINDINGS.products.map((p) => (p.ref === 'p2' ? { ...p, name: 'Pretzel Sticks', key: 'pretzel sticks', keeps: false } : p)) };
    const { items, leftOut } = makePlan({ ...ANSWER, additions: [], ideas: [], notes: [], tips: [{ ...AHEAD, name: 'Pretzel Sticks' }] }, named, HOME);
    expect([items[1]!.buyAhead, leftOut]).toEqual([{ quantity: 5, weeks: 4 }, []]);
    expect(describeFindings(named, HOME)).toBe(describeFindings({ ...named, products: named.products.map(({ keeps: _, ...p }) => p) }, HOME));
    expect(describeFindings(named, HOME)).not.toMatch(/keeps/i);
  });

  it('never gives raw poultry, ground meat or fish more than two days, or cooked meat more than four', () => {
    for (const [name, most] of [['Acme Boneless Skinless Chicken Breast', 2], ['Ground Beef, 80% Lean', 2], ['Atlantic Salmon Fillet', 2], ['Turkey Burgers', 2], ['Roasted Rosemary Chicken, Cold', 4], ['Cooked Shrimp', 4],
      ['Frozen Chicken Nuggets', null], ['Chicken Broth', null], ['Tuna in Water', null], ['Turkey Pepperoni', null], ['Strawberries', null], ['Roasted Red Peppers', null]] as const) expect(safeDays(name), name).toBe(most);
    const raw = { ...FINDINGS, products: FINDINGS.products.map((p) => (p.ref === 'p1' ? { ...p, name: 'Chicken Breast' } : p)) };
    const said = (keeps_days: number) => makePlan({ ...ANSWER, additions: [], ideas: [], notes: [], tips: [{ ...SHORT, name: 'Chicken Breast', keeps_days }] }, raw, HOME);
    expect([said(3).items[0]!.shortLife!.keepsDays, said(3).leftOut]).toEqual([2, ['3 days for Chicken Breast: 2 at most is safe']]);
    expect([said(1).items[0]!.shortLife!.keepsDays, said(1).leftOut]).toEqual([1, []]);
  });

  it('buys ahead only when that is more than a week takes', () => {
    const rare = { ...FINDINGS, products: FINDINGS.products.map((p) => (p.ref === 'p2' ? { ...p, weeks_bought: 1 } : p)) };
    expect(makePlan({ ...ANSWER, additions: [], ideas: [], notes: [], tips: [AHEAD] }, rare, HOME).leftOut).toEqual(['a buy_ahead tip for Rice: that is no more than a week takes']);
  });

  it('takes no advice on the kitchen: a tip has nowhere to put it', () => {
    const tip = (PLAN_TOOL.input_schema as { properties: { tips: { items: { properties: object } } } }).properties.tips.items.properties;
    expect(Object.keys(tip)).toEqual(['ref', 'name', 'kind', 'keeps_days', 'instead', 'weeks']);
  });

  it('must name the product it adds: milk in general is no answer', () => {
    const additions = (PLAN_TOOL.input_schema as { properties: { additions: { items: { required: string[]; properties: object } } } }).properties.additions.items;
    expect(additions.required).toContain('ref');
  });

  it('offers no more than five new things, and none without a shelf', () => {
    const ideas = MARKET.shelf.map((o, n) => ({ ...IDEA, ref: `n${n + 1}`, name: o.name }));
    const p = plan({ additions: [], ideas, tips: [], notes: [] });
    expect(p.items.filter((i) => i.kind === 'idea')).toHaveLength(5);
    expect(p.leftOut).toEqual(['the idea of New 76: too many ideas']);
    expect(plan({ additions: [], ideas, tips: [], notes: [] }, NO_MARKET).items.some((i) => i.kind === 'idea')).toBe(false);
  });

  it('leaves out what is said of one product under the ref of another', () => {
    const p = plan({ additions: [{ ...ADD, name: 'Sparkling water' }], ideas: [{ ...IDEA, name: 'Kiwis' }], tips: [{ ...AHEAD, name: 'Pears' }], notes: [] });
    expect(p.items.map((i) => [i.name, i.buyAhead])).toEqual([['Pears', null], ['Rice', null]]);
    expect(p.leftOut).toEqual(["adding Oat | Milk: its name is another product's", "the idea of Honey: its name is another product's", "a buy_ahead tip for Rice: its name is another product's"]);
  });

  it('checks at home first only for what it does not buy ahead', () => {
    expect(plan({ additions: [], ideas: [], tips: [CHECK], notes: [] }).items[1]).toMatchObject({ checkFirst: true, buyAhead: null });
    expect(plan({ additions: [], ideas: [], tips: [CHECK, AHEAD], notes: [] }).items[1]).toMatchObject({ checkFirst: false, buyAhead: { weeks: 4 } });
  });

  it('never tells them to look for what he adds himself', () => {
    const p = plan({ additions: [{ ...ADD, kind: 'sale' }], ideas: [], tips: [{ ref: 'p3', name: 'Oat Milk', kind: 'check_first' }], notes: [] });
    expect(p.items.find((i) => i.kind === 'sale')!.checkFirst).toBe(false);
    expect(p.leftOut).toEqual(['a check_first tip for Oat | Milk: he added it himself']);
  });

  describe('when things are needed', () => {
    const home: Home = { today: '2026-12-04', list: [listed('Birthday candles'), listed('Rice'), listed('Figs')] };
    const when = (priorities: object[], over: object = {}) => plan({ additions: [], ideas: [], tips: [], notes: [], priorities, ...over }, MARKET, home);
    const CANDLES = { ref: 'l1', name: 'Birthday candles', when: 'before_shop', by: '2026-12-06', why: 'The party is on l1 day.' };
    const FIGS = { ref: 'l2', name: 'Figs', when: 'on_sale', why: 'They keep.' };

    it('says it of each line the shop does not hold, and of a product in the shop', () => {
      const p = when([CANDLES, FIGS, { ref: 'p1', name: 'Pears', when: 'before_shop', by: '2026-12-07', why: 'None left.' }]);
      expect(p.leftOut).toEqual([]);
      expect(p.list).toEqual([
        { name: 'Birthday candles', neededBy: '2026-12-06', waitForSale: false, whenWhy: 'The party is on Birthday candles day.' },
        { name: 'Figs', neededBy: null, waitForSale: true, whenWhy: 'They keep.' },
      ]);
      expect(p.items.map((i) => [i.name, i.neededBy])).toEqual([['Pears', '2026-12-07'], ['Rice', null]]);
    });

    it('leaves out what breaks a rule, and says which lines he passed over', () => {
      expect(when([{ ...CANDLES, by: undefined }, { ...FIGS, name: 'Candles' }, { ...FIGS, ref: 'l9' }]).leftOut).toEqual([
        'when Birthday candles is needed: it has no day', "when Figs is needed: its name is another product's", 'when l9 is needed: it is not in the shop or on the list',
        "when Birthday candles is needed: he didn't say", "when Figs is needed: he didn't say",
      ]);
      for (const by of ['2026-12-03', '2026-12-08', 'soon']) expect(when([{ ...CANDLES, by }, FIGS]).list[0]!.neededBy).toBeNull();
      expect(when([CANDLES, FIGS, { ref: 'p2', name: 'Rice', when: 'on_sale', why }]).leftOut).toEqual(['when Rice is needed: it is on sale now']);
    });

    it('suggests an earlier shop only for what cannot wait, and a later one only when nothing is pressing', () => {
      const on = (day: string, priorities: object[] = [CANDLES, FIGS]) => when(priorities, { shop_day: { day, why: 'For l1.' } });
      const calm = [{ ...CANDLES, when: 'this_shop' }, FIGS];
      expect(on('2026-12-06').suggestedDay).toEqual({ day: '2026-12-06', why: 'For Birthday candles.' });
      expect(on('2026-12-11', calm).suggestedDay?.day).toBe('2026-12-11');
      expect(on('2026-12-08', calm)).toMatchObject({ suggestedDay: null, leftOut: [] });
      for (const [day, list, problem] of [['2026-12-07', [CANDLES, FIGS], 'nothing needs it sooner'], ['2026-12-06', calm, 'nothing needs it sooner'], ['2026-12-03', [CANDLES, FIGS], 'it has passed'],
        ['2026-12-09', [CANDLES, FIGS], "something can't wait"], ['2026-12-12', calm, 'it is too late'], ['Friday', calm, 'it is no day']] as const) {
        expect(on(day, [...list])).toMatchObject({ suggestedDay: null, leftOut: [`the shop on ${day}: ${problem}`] });
      }
    });
  });

  it('keeps what a person ticked when he plans again without it, and only that', () => {
    const last = plan(), next = plan({ additions: [], ideas: [], notes: [], tips: [] });
    const edits = { [itemId('2026-12-08', 'honey')]: { in: true }, [itemId('2026-12-08', 'oat | milk')]: { in: false } };
    const kept = (shop: Shop | null) => keepChosen(next, last, shop, '2026-12-08').items.map((i) => i.name);
    expect(kept({ day: '2026-12-08', listed: false, edits, declined: null, movedIds: {} })).toEqual(['Pears', 'Rice', 'Honey']);
    expect(kept(null)).toEqual(['Pears', 'Rice']);
    expect(keepChosen(next, undefined, null, '2026-12-08')).toEqual(next);
  });

  it('calls a sale only what is on sale now', () => {
    const sale = (ref: string, name: string) => plan({ additions: [{ ...ADD, kind: 'sale', ref, name }], ideas: [], tips: [], notes: [] });
    expect(sale('p3', 'Oat Milk').items.find((i) => i.kind === 'sale')?.name).toBe('Oat | Milk');
    expect(sale('p4', 'Figs').leftOut).toEqual(['adding Figs: it is not on sale']);
  });

  it('reads plans made before there was a shelf, or a word on when', () => {
    const { sku: _s, neededBy: _n, waitForSale: _w, whenWhy: _y, ...old } = plan().items[0]!, { list: _l, suggestedDay: _d, ...rest } = plan();
    expect(PlanSchema.parse({ ...rest, items: [old] })).toMatchObject({ items: [{ sku: null, neededBy: null, waitForSale: false }], list: [], suggestedDay: null });
  });

  it('fits its sentences to the tablet, at a word', () => {
    const p = plan({ headline: 'Word '.repeat(90), additions: [{ ...ADD, why: 'Because '.repeat(50) }] });
    expect(p.headline.length).toBeLessThanOrEqual(200);
    expect(p.headline).toMatch(/Word…$/);
    expect(p.items.find((i) => i.kind === 'need')!.why!.length).toBeLessThanOrEqual(160);
  });

  it('is refused whole when it is not the shape asked for', () => {
    expect(() => plan({ headline: ' ' })).toThrow();
    expect(() => plan({ tips: [{ ...SHORT, kind: 'other' }] })).toThrow();
  });
});

describe('the judge', () => {
  it('reads all of a long table of findings, and is told when anything is cut', async () => {
    const read = async (input: string) => {
      let said = '';
      await runQualityJudge('r', 's', input, 'o', { messages: { create: async (p) => { said = p.messages[0].content; return { content: [] }; } } });
      return said;
    };
    expect(await read(`${'x'.repeat(60_000)} p256`)).toContain('p256');
    expect(await read('x'.repeat(200_005))).toContain('[CUT HERE: 5 more');
  });
});

describe('the lens call', () => {
  let lens: FakeLens;
  let queued: JudgeJobInput[];
  let deps: LensCallDeps;
  beforeEach(() => {
    process.env.HOLONOGRAPH_AGENT_TOKEN = 'test-token';
    lens = fakeLens();
    queued = [];
    deps = { loadClient: async () => lensClient, loadTypes: async () => lensTypes, activeLensVersion: async () => 'lv-1', plan: planJudges, enqueueJudge: async (j) => { queued.push(j); } };
  });

  it('asks once, on its own surface, and owes one verdict that can see the findings', async () => {
    lens.reply(toolReply(PLAN_TOOL.name, ANSWER));
    expect((await planShop(FINDINGS, HOME, MARKET, {}, deps)).plan.headline).toBe('Pears first.');
    expect(lens.dispatches).toHaveLength(1);
    expect(lens.dispatches[0]).toMatchObject({ surfaceId: SURFACE, tools: [{ strict: true }] });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ judgeSurfaceId: JUDGE.judgeSurfaceId, subjectSurfaceId: SURFACE });
    expect(queued[0]!.surfaceInput).toContain('p4 | Figs');
  });

  it('throws when the lens refuses, or the tool was not called', async () => {
    lens.reply(httpFailure(404, 'NO_ROUTING'), toolReply('other', {}));
    await expect(planShop(FINDINGS, HOME, MARKET, {}, deps)).rejects.toThrow();
    await expect(planShop(FINDINGS, HOME, MARKET, {}, deps)).rejects.toThrow('no plan_weekly_shop call');
  });

  it('has a tool strict mode accepts', () => { expect(strictToolProblems(PLAN_TOOL as Parameters<typeof strictToolProblems>[0])).toEqual([]); });

  // The fixture is this agent's part of RupertLife aperture/contract.template.json, copied as it stands there.
  it('matches its declaration in the swarm contract', async () => {
    const [subject, judge] = declared.surfaces;
    expect([subject!.id, judge!.id]).toEqual([SURFACE, JUDGE.judgeSurfaceId]);
    for (const s of declared.surfaces) expect(s.dimensions.map((d) => d.id)).toContain(JUDGE.dimensionId);
    expect(declared.routings).toContainEqual({ surfaceId: SURFACE, lightSourceId: `${anthropicModelToCanonical(MODEL)}/${HOME_KEY_CHOICE}` });
    lens.reply(toolReply(PLAN_TOOL.name, ANSWER));
    await planShop(FINDINGS, HOME, MARKET, {}, deps);
    const event = JSON.stringify(lens.events[0]);
    for (const c of subject!.substrateColumns) expect(event, c.id).toContain(`"${c.id}"`);
    const declaredIds = new Set(subject!.substrateColumns.map((c) => c.id));
    expect([...event.matchAll(/"((?:grounding|cohort)\.[a-z_]+)"/g)].map((m) => m[1]!).filter((c) => !declaredIds.has(c))).toEqual([]);
  });
});

describe('the day of the next shop', () => {
  const order = (day: string, products: number): Order => OrderSchema.parse({ source: 'other', ref: `${day}-${products}`, store: 'S', day, deliveredAt: null, items: Array.from({ length: products }, (_, n) => ({ name: `Thing ${n}`, productId: null, quantity: 1, unit: null, paidCents: null, regularCents: null })) });

  it('counts a week from the last real shop, not from picking something up', () => {
    expect(lastShop([order('2026-12-12', 20), order('2026-12-05', 30), order('2026-12-14', 3)])).toBe('2026-12-12');
    expect(lastShop([order('2026-12-14', 3)])).toBeNull();
    expect(nextShopDay(null, '2026-12-12', '2026-12-14')).toEqual({ day: '2026-12-19', by: 'code', after: '2026-12-12' });
    expect(nextShopDay(null, '2026-12-01', '2026-12-14').day).toBe('2026-12-15');
    expect(nextShopDay(null, null, '2026-12-14').day).toBe('2026-12-14');
  });

  it("keeps a person's day until the shop has happened", () => {
    const kept = { day: '2026-12-17', by: 'person' as const, after: '2026-12-12' };
    expect(nextShopDay(kept, '2026-12-12', '2026-12-14')).toEqual(kept);
    expect(nextShopDay(kept, '2026-12-12', '2026-12-17').day).toBe('2026-12-17');
    expect(nextShopDay(kept, '2026-12-17', '2026-12-18')).toEqual({ day: '2026-12-24', by: 'code', after: '2026-12-17' });
    // Passed, with no order recorded yet: it is taken to have happened.
    expect(nextShopDay(kept, '2026-12-12', '2026-12-18')).toEqual({ day: '2026-12-24', by: 'code', after: '2026-12-12' });
  });
});
