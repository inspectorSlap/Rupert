// What the cart task is told to do, from the cart as just read, and whether the next read shows it done. Every product here is made up.
import { describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { cartTask } from '../src/groceries/cart-start';
import { nextCall, ReadItemSchema, rowsOf, settle, type Asked, type CartDoc, type CartRow } from '../src/groceries/cart';

const row = (item: string, name: string, quantity: number): CartRow => ({ item, name, size: null, quantity, unit: 'each' });
let n = 0;
const ask = (over: Partial<Asked>): Asked => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, at: `2026-12-20T12:00:${String(n % 60).padStart(2, '0')}Z`, row: null, item: null, product: null,
  key: 'oats', name: 'Oats', quantity: 1, unit: 'each', state: 'waiting', why: null, aim: null, settledAt: null, expireAt: Timestamp.fromMillis(0), pieces: null, ...over,
});
const fresh = (): { added: CartDoc['added']; seen: CartDoc['seen'] } => ({ added: {}, seen: {} });
const cart = [row('1', 'Acme Oats', 2), row('2', 'Salt', 1), row('3', 'Tea', 3)];

describe('the cart call', () => {
  it('sets a row a person set on a tablet, lowering or taking it off, and says when the row has gone', () => {
    const { added, seen } = fresh();
    const lower = ask({ row: 'c3', item: '3', key: 'tea', name: 'Tea', quantity: 1 }), off = ask({ row: 'c2', item: '2', key: 'salt', name: 'Salt', quantity: 0 });
    const gone = ask({ row: 'c9', item: '9', quantity: 2 }), same = ask({ row: 'c1', item: '1', quantity: 2 });
    const r = nextCall(cart, [lower, off, gone, same], added, seen);
    expect(r.call).toEqual({ item_updates: [{ product_id: '3', quantity: 1 }, { product_id: '2', quantity: 0 }], quick_add_search_queries: [] });
    expect(r.now).toEqual([{ id: gone.id, state: 'failed', why: 'It is no longer in the cart.' }, { id: same.id, state: 'done', why: null }]);
    const sent = [lower, off].map((a) => ({ ...a, state: 'sending' as const, aim: r.aims.get(a.id)! }));
    expect(settle([row('1', 'Acme Oats', 2), row('3', 'Tea', 1)], sent, {}, added, seen).map((s) => s.state)).toEqual(['done', 'done']);
    expect(settle(cart, sent, {}, added, seen).map((s) => s.why)).toEqual(['The cart did not take it.', 'The cart did not take it.']);
  });

  it('adds what is not there by a search, and only raises what is', () => {
    const { added, seen } = fresh();
    const more = ask({ key: 'tea', name: 'Tea', quantity: 5 }), enough = ask({ key: 'acme oats', name: 'Acme Oats', quantity: 1 }), add = ask({ key: 'gold kiwis', name: 'Gold Kiwis', quantity: 1.6 });
    const r = nextCall(cart, [more, enough, add], added, seen);
    expect(r.call).toEqual({ item_updates: [{ product_id: '3', quantity: 5 }], quick_add_search_queries: [{ query: 'Gold Kiwis', quantity: 2 }] });
    expect(r.now).toEqual([{ id: enough.id, state: 'done', why: null }]);
    const sent = [more, add].map((a) => ({ ...a, state: 'sending' as const, aim: r.aims.get(a.id)! }));
    const after = [...cart.filter((c) => c.item !== '3'), row('3', 'Tea', 5), row('7', 'Greengrocer Gold Kiwifruit Kiwis', 2)];
    expect(settle(after, sent, { 1: 2, 2: 1, 3: 3 }, added, seen).map((s) => s.state)).toEqual(['done', 'done']);
    expect(added).toEqual({ tea: { item: '3', quantity: 2 }, 'gold kiwis': { item: '7', quantity: 2 } });
    expect(seen['gold kiwis']).toBe('7');
    // Next time it is added by its own id.
    expect(nextCall([], [ask({ key: 'gold kiwis', name: 'Gold Kiwis', quantity: 1 })], {}, seen).call!.item_updates).toEqual([{ product_id: '7', quantity: 1 }]);
    expect(settle(cart, [{ ...add, state: 'sending', aim: r.aims.get(add.id)! }], { 1: 2, 2: 1, 3: 3 }, {}, {})[0]!.why).toBe('Instacart found nothing by that name.');
  });

  it('takes back only what the task added, and nothing a person put there', () => {
    const added = { tea: { item: '3', quantity: 2 } }, seen = {};
    const back = ask({ key: 'tea', name: 'Tea', quantity: 0 }), theirs = ask({ key: 'salt', name: 'Salt', quantity: 0 });
    const r = nextCall(cart, [back, theirs], added, seen);
    expect(r.call).toEqual({ item_updates: [{ product_id: '3', quantity: 1 }], quick_add_search_queries: [] });
    expect(r.now).toEqual([{ id: theirs.id, state: 'done', why: null }]);
    expect(settle([row('3', 'Tea', 1)], [{ ...back, state: 'sending', aim: r.aims.get(back.id)! }], {}, added, seen)[0]!.state).toBe('done');
    expect(added).toEqual({});
  });

  it('touches one thing once a call, and asks for nothing when nothing waits', () => {
    const { added, seen } = fresh();
    const a = ask({ row: 'c3', item: '3', quantity: 1 }), b = ask({ row: 'c3', item: '3', quantity: 4 });
    const r = nextCall(cart, [a, b], added, seen);
    expect([r.call!.item_updates, [...r.aims.keys()], r.now]).toEqual([[{ product_id: '3', quantity: 1 }], [a.id], []]);
    expect(nextCall(cart, [], added, seen).call).toBeNull();
  });

  it('sends a weight as how many that is, and says so when it can\'t', () => {
    const r = nextCall([], [ask({ key: 'plums', name: 'Plums', quantity: 2.1, unit: 'lb', pieces: 5 }), ask({ key: 'yams', name: 'Yams', quantity: 3.4, unit: 'lb' })], {}, {});
    expect(r.call!.quick_add_search_queries).toEqual([{ query: 'Plums', quantity: 5 }]);
    expect(r.now.map((s) => [s.state, s.why])).toEqual([['failed', 'It is sold by weight, and what one weighs is not known. Add it on Instacart.']]);
    // Enough there already, by count; and none of it needs no count.
    expect(nextCall([row('5', 'Plums', 5)], [ask({ key: 'plums', name: 'Plums', quantity: 2.1, unit: 'lb', pieces: 5 })], {}, {}).now[0]!.state).toBe('done');
    expect(nextCall([row('5', 'Plums', 5)], [ask({ key: 'plums', name: 'Plums', quantity: 0, unit: 'lb' })], { plums: { item: '5', quantity: 5 } }, {}).call!.item_updates).toEqual([{ product_id: '5', quantity: 0 }]);
  });

  it('says when Instacart put in another product than the one named, and adds no more of it', () => {
    const { added, seen } = fresh();
    const pear = { product: 'ppear', key: 'pear', name: 'Pear', quantity: 1 }, bag = row('8', 'Acme Pears, Bagged, FAMILY PACK', 1);
    const first = ask(pear), r = nextCall([], [first], added, seen);
    const why = 'Instacart put in another one: Acme Pears, Bagged, FAMILY PACK.';
    expect(settle([bag], [{ ...first, state: 'sending', aim: r.aims.get(first.id)! }], {}, added, seen)).toEqual([{ id: first.id, state: 'failed', why }]);
    expect([added, seen]).toEqual([{ pear: { item: '8', quantity: 1 } }, {}]);
    const again = nextCall([bag], [ask({ ...pear, quantity: 3 })], added, seen);
    expect([again.call, again.now[0]!.why]).toEqual([null, why]);
    // It can be taken back, and once the right one's id is known, that is what goes in.
    expect(nextCall([bag], [ask({ ...pear, quantity: 0 })], added, seen).call!.item_updates).toEqual([{ product_id: '8', quantity: 0 }]);
    expect(nextCall([bag], [ask(pear)], added, { pear: '4' }).call!.item_updates).toEqual([{ product_id: '4', quantity: 1 }]);
    // The same words in another order are the same product.
    const oats = ask({ product: 'poats', key: 'oats rolled', name: 'Oats, Rolled' }), o = nextCall([], [oats], {}, {});
    expect(settle([row('6', 'Rolled Oats', 1)], [{ ...oats, state: 'sending', aim: o.aims.get(oats.id)! }], {}, {}, {})[0]!.state).toBe('done');
  });

  it('keeps of a read only the items, whole, once each', () => {
    expect(rowsOf(ReadItemSchema.array().parse([
      { product_id: 2748189, name: ' Bananas ', size: 'per lb', quantity: 3, quantity_type: 'each' }, { product_id: '2748189', name: 'Bananas', quantity: 1 },
      { product_id: '9', name: 'Ground Beef', size: null, quantity: 1.5, quantity_type: 'weight' }, { product_id: '10', name: 'Gone', quantity: 0 },
    ]))).toEqual([{ item: '2748189', name: 'Bananas', size: 'per lb', quantity: 3, unit: 'each' }, { item: '9', name: 'Ground Beef', size: null, quantity: 1.5, unit: 'lb' }]);
  });
});

describe('the cart task to start', () => {
  it('is there only with its id and its key, and nothing else can go in its address', () => {
    expect(cartTask({ HOME_CART_TASK: 'trig_made1up', K: ' a-key\n' }, 'K')).toEqual({ id: 'trig_made1up', key: 'a-key' });
    for (const env of [{}, { HOME_CART_TASK: 'trig_made1up' }, { K: 'a-key' }, { HOME_CART_TASK: 'trig_x/../../other', K: 'a-key' }]) expect(cartTask(env, 'K')).toBeNull();
  });
});
