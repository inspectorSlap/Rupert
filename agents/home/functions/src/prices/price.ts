// What a product costs, for showing. The store's price when it was checked lately; otherwise the newest price known, from
// the store or the last order, marked `dated` so it is shown with an asterisk. Pure.
import { HOME_ZONE, homeDay } from '../platform/home';
import { startOfDay } from '../platform/local-time';
import type { Order } from '../shopping/history';
import { nameKey } from '../shopping/item';
import type { StorePrice, StoreProduct } from './kind';

/** Two daily checks: one missed run doesn't put an asterisk on everything. */
export const FRESH_MS = 48 * 3_600_000;

export interface Known {
  key: string; name: string; unit: 'each' | 'lb';
  /** The day it was last bought. */
  bought: string;
  /** Every regular price it has been bought at, for one. */
  prices: number[];
  last: { day: string; cents: number } | null;
}
export interface Price { nowCents: number; regularCents: number; saleEnds: string | null; at: string; dated: boolean }
export interface Checked { product: StoreProduct | null; checkedAt: string | null }

/** Each product the house has bought, under its newest name, with what it has cost. */
export function knownProducts(orders: Order[]): Map<string, Known> {
  const out = new Map<string, Known>();
  for (const o of [...orders].sort((a, b) => a.day.localeCompare(b.day))) {
    for (const i of o.items) {
      const key = nameKey(i.name), unit = i.unit === 'lb' ? 'lb' : 'each';
      const before = out.get(key);
      // A price for one is no price for a pound.
      const k: Known = before?.unit === unit ? before : { key, name: i.name, unit, bought: o.day, prices: [], last: null };
      k.name = i.name;
      k.bought = o.day;
      if (i.paidCents !== null) {
        const regular = Math.round((i.regularCents ?? i.paidCents) / i.quantity);
        if (regular > 0) {
          if (!k.prices.includes(regular)) k.prices.push(regular);
          k.last = { day: o.day, cents: regular };
        }
      }
      out.set(key, k);
    }
  }
  return out;
}

export const storePrice = (p: StoreProduct | null, unit: Known['unit']): StorePrice | null => (unit === 'lb' ? p?.pound : p?.each) ?? null;

/** What one of a thing sold by weight weighs, in pounds, by the store's own two prices for it. Null when it doesn't say. */
export const pieceLb = (p: StoreProduct | null): number | null => (p?.each && p.pound ? p.each.regularCents / p.pound.regularCents : null);

export function priceOf(known: Known, checked: Checked | undefined, today: string, nowMs: number): Price | null {
  const store = storePrice(checked?.product ?? null, known.unit);
  if (store && checked?.checkedAt && (!known.last || homeDay(Date.parse(checked.checkedAt)) >= known.last.day || nowMs - Date.parse(checked.checkedAt) <= FRESH_MS)) {
    const over = store.saleEnds !== null && store.saleEnds < today;
    return {
      nowCents: over ? store.regularCents : store.nowCents, regularCents: store.regularCents, saleEnds: over ? null : store.saleEnds,
      at: checked.checkedAt, dated: nowMs - Date.parse(checked.checkedAt) > FRESH_MS,
    };
  }
  return known.last && { nowCents: known.last.cents, regularCents: known.last.cents, saleEnds: null, at: startOfDay(known.last.day, HOME_ZONE).toISOString(), dated: true };
}
