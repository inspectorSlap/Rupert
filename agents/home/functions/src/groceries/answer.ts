// The household's groceries, told to another agent: what the tablet is told (contracts/house-groceries-v1.ts), without its ids
// and pictures, and in words and dollars. It comes from the same kept feed, so the two can't disagree. Read only. Pure, but for `askGroceries`.
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { HouseGroceries, HouseOrders } from '../contracts/house-groceries-v1';
import { wordsOf } from '../prices/words';
import { keptFeed, keptOrders } from './feed';

export const AskSchema = z.strictObject({ ask: z.literal('groceries'), find: z.string().trim().min(1).max(80).optional() });
export type Ask = z.infer<typeof AskSchema>;

/** The most products, and the most past purchases, a search answers with. */
const MAX_FOUND = 20;
const dollars = (cents: number | null): number | null => (cents === null ? null : cents / 100);
/** Leaves out what isn't known, so the answer is short. */
const known = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== false && v !== undefined)) as Partial<T>;

export function answerGroceries(s: HouseGroceries, past: HouseOrders['orders'], find?: string) {
  const products = new Map(s.products.map((p) => [p.id, p]));
  const priceOf = (id: string | null) => {
    const p = id ? products.get(id) : undefined;
    return p ? known({ price: dollars(p.nowCents), priceIsOld: p.dated, regularPrice: p.regularCents !== p.nowCents ? dollars(p.regularCents) : null, saleEnds: p.saleEnds }) : {};
  };
  const planned = (s.plan?.items ?? []).map((i) => ({ ticked: i.in, ...known({ name: i.name, quantity: i.quantity, unit: i.unit, why: i.why, neededBy: i.by, waitingForSale: i.wait }), ...priceOf(i.product) }));
  const last = past[0];

  const want = new Set(find ? wordsOf(find) : []);
  /** Those whose name shares a word with the search, the most words first; otherwise in the order they came. */
  const like = <T>(all: T[], name: (x: T) => string): T[] => all.map((x) => ({ x, n: new Set(wordsOf(name(x)).filter((w) => want.has(w))).size }))
    .filter((r) => r.n > 0).sort((a, b) => b.n - a.n).slice(0, MAX_FOUND).map((r) => r.x);

  return {
    list: s.list.map((l) => known({ name: l.name, quantity: l.quantity, unit: l.unit, addedAt: l.addedAt, neededBy: l.by, waitingForSale: l.wait, ...priceOf(l.product) })),
    cart: s.cart ? {
      state: s.cart.state, readAt: s.cart.readAt,
      items: s.cart.rows.map((r) => known({ name: r.name, size: r.size, quantity: r.quantity, unit: r.unit, ...priceOf(r.product) })),
      askedOnTablets: s.cart.pending.map((p) => known({ name: p.name, quantity: p.quantity, unit: p.unit, state: p.state, why: p.why })),
    } : null,
    plan: s.plan ? {
      shoppingDay: s.plan.day, state: s.plan.state, headline: s.plan.headline, putOnTheList: s.plan.listed,
      ticked: planned.filter((i) => i.ticked).map(({ ticked: _, ...i }) => i), notTicked: planned.filter((i) => !i.ticked).map(({ ticked: _, ...i }) => i),
      suggestedDay: s.plan.suggest,
    } : null,
    shopsAfter: s.later.map((l) => ({ day: l.day, usuallyDue: l.due.flatMap((id) => products.get(id)?.name ?? []) })),
    lastOrder: last ? { day: last.day, store: last.store, takenFromCartBeforeItEmptied: last.fromCart === true, items: last.items.map((i) => known({ name: i.name, quantity: i.quantity, unit: i.unit })) } : null,
    ...(find ? {
      found: {
        words: find,
        products: like(s.products, (p) => p.name).map((p) => known({ name: p.name, size: p.size, ...priceOf(p.id), usualPrice: dollars(p.usualCents), bestPrice: dollars(p.bestCents), lastBought: p.lastBought, weeksBought: p.weeksBought || null })),
        bought: like(past.flatMap((o) => o.items.map((i) => ({ day: o.day, ...i }))), (i) => i.name).map((i) => known({ day: i.day, name: i.name, quantity: i.quantity, unit: i.unit, paid: dollars(i.paidCents) })),
      },
    } : {}),
  };
}
export type GroceriesAnswer = ReturnType<typeof answerGroceries>;

export async function askGroceries(db: Firestore, ask: Ask, nowMs: number): Promise<GroceriesAnswer> {
  const [feed, orders] = [await keptFeed(db, nowMs), await keptOrders(db)];
  return answerGroceries(JSON.parse(feed) as HouseGroceries, orders ? (JSON.parse(orders) as HouseOrders).orders : [], ask.find);
}
