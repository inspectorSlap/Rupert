// The shopping history and list, without a database. Every order here is made up.
import { describe, expect, it } from 'vitest';
import { OrderSchema, tally, type Order } from '../src/shopping/history';
import { csvRows, readOrderFile } from '../src/shopping/import';
import { nameKey, recordId, sameItem } from '../src/shopping/item';
import { answers, type ListLine } from '../src/shopping/list';

const ZONE = 'America/New_York';
const exported = (over: object = {}) => JSON.stringify({
  order_id: '900001', retailer_id: '1', retailer_slug: 'sample', retailer_name: 'Sample Market', delivered_at: '2026-12-02T02:30:00Z', item_count: 1,
  items: [{ item_id: 'items_1-5', product_id: '42', name: 'Whole Milk', quantity: 2, quantity_type: 'each' }], ...over,
});

describe('items', () => {
  it('are the same by id, or by name whatever the case, accents and punctuation', () => {
    expect(nameKey("  Rosé  Jalapeño, D'Or ")).toBe('rose jalapeno d or');
    expect(nameKey('!!!')).toBe('!!!');
    const a = { name: 'Milk', productId: '1' };
    expect(sameItem(a, { name: 'Other', productId: '1' })).toBe(true);
    expect(sameItem(a, { name: 'MILK', productId: '2' })).toBe(true);
    expect(sameItem({ name: 'Milk', productId: null }, { name: 'Eggs', productId: null })).toBe(false);
    expect(recordId('a', 'bc')).not.toBe(recordId('ab', 'c'));
  });
});

describe('reading an Instacart export', () => {
  it("keeps the order, its exact products, and the home's own day", () => {
    expect(readOrderFile(`${exported()}\n\n`, ZONE)).toEqual({ problems: [], orders: [{
      source: 'instacart', ref: '900001', store: 'Sample Market', day: '2026-12-01', deliveredAt: '2026-12-02T02:30:00.000Z',
      items: [{ name: 'Whole Milk', productId: '42', quantity: 2, unit: 'each', paidCents: null, regularCents: null }],
    }] });
  });

  it('names each order it could not read and keeps the rest', () => {
    const file = [exported(), '{oops', JSON.stringify({ order_id: '2', skipped: true, reason: 'x' }), exported({ order_id: '3', delivered_at: null }), exported({ order_id: '4', items: [] })].join('\n');
    const { orders, problems } = readOrderFile(file, ZONE);
    expect(orders.map((o) => o.ref)).toEqual(['900001']);
    expect(problems.map((p) => p.slice(0, 7))).toEqual(['line 2:', 'line 3:', 'line 4:', 'line 5:']);
  });
});

describe('reading a CSV', () => {
  it('finds its columns by name and groups rows into orders', () => {
    const csv = '﻿Order ID,Order Date,Retailer,Item Name,Qty\r\n7,12/1/2026,Sample Market,"Bread, ""seeded""",1\r\n7,12/1/2026,Sample Market,Eggs,2\r\n8,"Dec 5, 2026",Sample Market,Eggs,\r\n';
    const { orders, problems } = readOrderFile(csv, ZONE);
    expect(problems).toEqual([]);
    expect(orders.map((o) => [o.ref, o.day, o.items.map((i) => `${i.quantity} ${i.name}`)])).toEqual([['7', '2026-12-01', ['1 Bread, "seeded"', '2 Eggs']], ['8', '2026-12-05', ['1 Eggs']]]);
  });

  it('needs only a date and an item when the store is named for it', () => {
    const csv = 'date,item\n2026-12-01,Milk\n2026-12-01,Eggs\n2026-12-08,Milk';
    expect(readOrderFile(csv, ZONE, { store: 'Sample Market' }).orders.map((o) => [o.ref, o.items.length])).toEqual([['Sample Market 2026-12-01', 2], ['Sample Market 2026-12-08', 1]]);
    expect(readOrderFile(csv, ZONE).problems).toHaveLength(3);
  });

  it('keeps what a line cost, and what it would have cost off sale', () => {
    const csv = 'date,store,item,qty,unit,paid,regular\n2026-12-01,S,Milk,2,each,"$1,204.50",\n2026-12-01,S,Apples,1.3,lb,$4.1,5.79\n2026-12-01,S,Eggs,1,each,,\n2026-12-01,S,Tea,1,each,3.00,2.00\n2026-12-01,S,Jam,1,each,free,';
    const { orders, problems } = readOrderFile(csv, ZONE);
    expect(orders[0]!.items.map((i) => [i.name, i.paidCents, i.regularCents])).toEqual([['Milk', 120450, null], ['Apples', 410, 579], ['Eggs', null, null]]);
    expect(problems.map((p) => p.split(':')[0])).toEqual(['line 5', 'line 6']);
  });

  const days = (dates: string[], zone = 'Europe/Berlin', order?: 'day-first' | 'month-first') =>
    readOrderFile(['date,item', ...dates.map((d) => `${d},Milk`)].join('\n'), zone, { store: 'S', ...(order && { dates: order }) }).orders.map((o) => o.day);
  it('learns from one date whether the day or the month comes first in the whole file', () => {
    expect(days(['03/04/2026', '26/12/2026', '1/2/26'])).toEqual(['2026-04-03', '2026-12-26', '2026-02-01']);
    expect(days(['03/04/2026', '12/26/2026'])).toEqual(['2026-03-04', '2026-12-26']);
    expect(days(['26-12-2026', '03-04-2026'])).toEqual(['2026-12-26', '2026-04-03']);
    expect(days(['12-26-2026', '03-04-2026'])).toEqual(['2026-12-26', '2026-03-04']);
    expect(days(['03/04/2026', '26/12/2026'], ZONE)).toEqual(['2026-04-03', '2026-12-26']);
    expect(days(['03.04.2026', '4.5.26'])).toEqual(['2026-04-03', '2026-05-04']);
  });

  it('asks when nothing in the file settles it, and takes the answer', () => {
    expect(() => days(['03/04/2026', '05/05/2026'])).toThrow('"03/04/2026" could be day first or month first');
    expect(() => days(['26/12/2026', '12/26/2026'])).toThrow('Say --dates');
    expect(days(['03/04/2026'], 'Europe/Berlin', 'day-first')).toEqual(['2026-04-03']);
    expect(days(['03/04/2026'], 'Europe/Berlin', 'month-first')).toEqual(['2026-03-04']);
    expect(days(['05/05/2026', '2026-06-01'])).toEqual(['2026-05-05', '2026-06-01']);
  });

  it('reads the month first in the US, as before', () => {
    expect(days(['03/04/2026'], ZONE)).toEqual(['2026-03-04']);
    expect(days(['3/4/26'], 'America/Los_Angeles')).toEqual(['2026-03-04']);
  });

  it('reads other currencies, a decimal comma, and the semicolons that come with it', () => {
    const paid = (prices: string[]) => readOrderFile(['date;item;paid', ...prices.map((p) => `2026-12-01;Milk;${p}`)].join('\n'), 'Europe/Berlin', { store: 'S' }).orders[0]!.items.map((i) => i.paidCents);
    expect(paid(['3,49', '1.204,50 €', '€3.49', '£1,204.50', '1 204,50 kr', "CHF 1'204.50", 'EUR 2,5', 'US$4', '12,99 zł', '₹1,204.5', '$1,204']))
      .toEqual([349, 120450, 349, 120450, 120450, 120450, 250, 400, 1299, 120450, 120400]);
    expect(readOrderFile('date;item;qty\n2026-12-01;Käse;0,454\n2026-12-01;Milch;1,5', 'Europe/Berlin', { store: 'S' }).orders[0]!.items.map((i) => i.quantity)).toEqual([0.454, 1.5]);
  });

  it('does not take a column that may be a unit or order price for the line price', () => {
    expect(readOrderFile('date,store,item,price,total\n2026-12-01,S,Milk,3.00,90.00', ZONE).orders[0]!.items[0]!.paidCents).toBeNull();
  });

  it('reports a bad row by the line it is on, after a field that spans lines', () => {
    const csv = 'date,store,item,qty\n2026-12-01,S,"Two\nlines",1\nsoon,S,Milk,1\n2026-12-01,S,Milk,lots\n2026-12-01,S,,1\n2026-12-01,S,Eggs,0';
    const { orders, problems } = readOrderFile(csv, ZONE);
    expect(orders[0]!.items.map((i) => i.name)).toEqual(['Two lines']);
    expect(problems.map((p) => p.split(':')[0])).toEqual(['line 4', 'line 5', 'line 6', 'line 7']);
  });

  it('refuses a file it cannot make sense of', () => {
    expect(() => readOrderFile('  ', ZONE)).toThrow('empty');
    expect(() => readOrderFile('when,what\n1,2', ZONE)).toThrow('no date or item name column in: when, what');
    expect(() => csvRows('a,"b\nc')).toThrow('never closed');
  });
});

const order = (day: string, names: string[], over: Partial<Order> = {}): Order => OrderSchema.parse({
  source: 'instacart', ref: day, store: 'Sample Market', day, deliveredAt: null, items: names.map((name) => ({ name, productId: null, quantity: 1, unit: null, paidCents: null, regularCents: null })), ...over,
});

describe('the tally', () => {
  it('counts days, not lines, across stores, and shows the newest name', () => {
    const out = tally([order('2026-12-08', ['MILK', 'Milk']), order('2026-12-01', ['Milk', 'Eggs']), order('2026-12-08', ['milk'], { ref: 'b', store: 'Other' })]);
    expect(out).toEqual([
      { name: 'milk', productId: null, days: ['2026-12-01', '2026-12-08'], stores: ['Sample Market', 'Other'] },
      { name: 'Eggs', productId: null, days: ['2026-12-01'], stores: ['Sample Market'] },
    ]);
  });
});

describe('an order answers a line', () => {
  const line: ListLine = { name: 'Milk', productId: null, quantity: 1, unit: null, store: null, state: 'needed', addedAt: '2026-12-08T15:00:00Z', changedAt: '2026-12-08T15:00:00Z' };
  const dayOf = (iso: string) => iso.slice(0, 10);
  it('when it came after the line was added and holds the product', () => {
    expect(answers(order('2026-12-08', ['milk']), line, dayOf)).toBe(true);
    expect(answers(order('2026-12-07', ['milk']), line, dayOf)).toBe(false);
    expect(answers(order('2026-12-09', ['eggs']), line, dayOf)).toBe(false);
    expect(answers(order('2026-12-08', ['milk'], { deliveredAt: '2026-12-08T14:00:00Z' }), line, dayOf)).toBe(false);
    expect(answers(order('2026-12-08', ['milk'], { deliveredAt: '2026-12-08T16:00:00Z' }), line, dayOf)).toBe(true);
  });
});
