// What the tablet is told about groceries (contracts/house-groceries-v1.ts): the plan with what a person changed on it, the
// list, the products and the store searches. It is built when something changes and kept whole, so the Pi's minute-by-minute
// asking reads one document; the past orders are kept beside it, since they change only when one is recorded. `project` is pure; the rest is its reading and writing.
import { createHash } from 'node:crypto';
import { FieldValue, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import {
  MAX_BOUGHT, MAX_CART_ROWS, MAX_DUE, MAX_FOUND, MAX_ITEMS, MAX_KIN, MAX_LATER, MAX_LINES, MAX_LOOKS, MAX_NAME, MAX_ORDERS, MAX_PENDING, MAX_PRODUCTS, MAX_SIZE, MAX_STATE_BYTES, MAX_STORE, MAX_WHY,
  isPicture, OrdersSchema, stateSchemaFor, type HouseGroceries, type HouseItem, type HouseOrders, type HouseProduct,
} from '../contracts/house-groceries-v1';
import { COL } from '../firestore/collections';
import { homeDay } from '../platform/home';
import { knownProducts, priceOf, type Known, type Price } from '../prices/price';
import { plainly, readShelf, shelfPrice, type ShelfRecord } from '../prices/shelf';
import { readStoreProducts, type StoreRecord } from '../prices/store';
import type { StoreProduct } from '../prices/kind';
import { STORE } from '../prices/stores';
import { readOrders, type Order } from '../shopping/history';
import { nameKey, recordId } from '../shopping/item';
import { readList, type ListLine } from '../shopping/list';
import { readCart, rowId, type Asked, type CartDoc } from './cart';
import { addDays } from './day';
import type { Findings } from './findings';
import { recentLooks, type Look } from './looks';
import { WEEK, type Plan } from './plan-shape';
import { openSuggestion, readShop, type Shop } from './shop';
import { currentPlan, readFindings, type StoredPlan } from './store';

const PICTURES = STORE?.pictures ?? null, TellSchema = stateSchemaFor(PICTURES);

type PlanItem = Plan['items'][number];
/** Ids the tablet can hold: short, and the same for the same thing each time. */
export const productId = (key: string): string => `p${recordId(key).slice(0, 20)}`;
export const keyOf = (i: PlanItem): string => i.key ?? nameKey(i.name);
export const itemId = (day: string, key: string): string => `i${recordId(day, key).slice(0, 20)}`;
export const lineId = (name: string): string => `l${recordId(nameKey(name)).slice(0, 20)}`;

/** Text as the contract takes it: printable, single spaces, cut to fit. */
const plain = (s: string, most: number): string => Array.from(s.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()).slice(0, most).join('').trim();
const tenth = (n: number): number => Math.min(999, Math.max(0.1, Math.round(n * 10) / 10));
const seconds = (iso: string): string => `${new Date(iso).toISOString().slice(0, 19)}Z`;

/** A product the tablet may be shown, from whichever of our records knows it. */
interface Known1 { key: string; name: string; unit: 'each' | 'lb'; store: StoreProduct | null; price: Price | null }

export interface FeedInputs {
  orders: Order[]; store: Map<string, StoreRecord>; shelf: ShelfRecord[]; findings: Findings | null; plan: StoredPlan | null; shop: Shop | null;
  list: ListLine[]; looks: Look[]; nowMs: number;
  /** The Instacart cart as last read, null when never, and what tablets asked of it. */
  cart: { cart: CartDoc | null; changes: Asked[] };
}
export interface Feed {
  /** The contract's state, without the fields that are set when it is kept. */
  state: Omit<HouseGroceries, 'revision' | 'at' | 'orders'>;
  past: HouseOrders['orders'];
  /** What each id stands for, to act on a change. */
  products: Map<string, Known1>; items: Map<string, { item: PlanItem; swaps: Set<string> }>; lines: Map<string, ListLine>;
  /** The item an id means now: its own, or the one it became when the shop was moved. */
  itemOf: (id: string) => string | undefined;
}

/** Other products of the same kind the house buys: the same brand, and at least half of the rest of the name. */
function kinOf(k: Known, all: Known[]): Known[] {
  const brand = (n: string): string => n.split(/\s/)[0]!.toLowerCase();
  const mine = new Set(plainly(k.name));
  return all.flatMap((o) => {
    if (o.key === k.key || brand(o.name) !== brand(k.name)) return [];
    const theirs = plainly(o.name), shared = theirs.filter((w) => mine.has(w)).length;
    const like = shared / Math.min(mine.size, theirs.length);
    return shared && like >= 0.5 ? [{ o, like }] : [];
  }).sort((a, b) => b.like - a.like || a.o.name.localeCompare(b.o.name)).slice(0, MAX_KIN).map((x) => x.o);
}

/** Where an item is shown. What is only maybe wanted is always with the maybes, whatever else is said of it, since it is not
 *  ticked; on the others the tips decide. */
function sectionOf(i: PlanItem): HouseItem['section'] {
  if (i.from === 'rupert') return 'adds';
  if (i.likely === 'maybe') return 'maybe';
  return i.checkFirst ? 'check' : i.shortLife ? 'fresh' : i.buyAhead ? 'ahead' : 'usual';
}
const ORDER: HouseItem['section'][] = ['check', 'fresh', 'ahead', 'usual', 'adds', 'maybe'];

/** When a thing is needed, as the contract says it: `by` a day, or `wait` for a sale, or neither and so no reason. */
function whenOf(i: Plan['list'][number] | undefined): Pick<HouseItem, 'by' | 'wait' | 'whenWhy'> {
  const by = i?.neededBy ?? null, wait = by === null && i?.waitForSale === true;
  return { by, wait, whenWhy: i?.whenWhy && (by || wait) ? plain(i.whenWhy, MAX_WHY) || null : null };
}

/** Bought in fewer weeks than this, a product has no "usually". */
const MIN_WEEKS = 4;
/** The shops after the next, a week apart, with the few things the house buys in the most weeks: replayed on 29 past days, about
 *  7 in 10 of six such things were bought that week. What this plan buys ahead won't have run out. Pure. */
function laterShops(day: string, findings: Findings | null, items: PlanItem[]): { day: string; due: string[] }[] {
  const ahead = new Map(items.map((i) => [keyOf(i), i.buyAhead?.weeks ?? 1]));
  const usual = (findings?.products ?? []).filter((p) => p.weeks_bought >= MIN_WEEKS && p.status !== 'stopped' && p.status !== 'stocked')
    .sort((a, b) => b.weeks_bought / b.weeks - a.weeks_bought / a.weeks || b.weeks_bought - a.weeks_bought || a.name.localeCompare(b.name));
  return Array.from({ length: MAX_LATER }, (_, n) => ({
    day: addDays(day, WEEK * (n + 1)), due: usual.filter((p) => (ahead.get(p.key) ?? 1) <= n + 1).slice(0, MAX_DUE).map((p) => p.key),
  })).filter((s) => s.due.length);
}

/** A name as the contract takes it, never empty. */
const named = (s: string): string => plain(s, MAX_NAME) || 'Unnamed';

/** The past orders as the tablet is told them, newest first, as many as fit. The cart as it was before it emptied comes first,
 *  "as it was on the list", until an order of that day or later is imported. Pure. */
export function pastOrders(orders: Order[], emptied: CartDoc['emptied'] = null): HouseOrders['orders'] {
  const when = (o: Order): string => `${o.day} ${o.deliveredAt ?? ''}`;
  const listed = emptied && !orders.some((o) => o.day >= emptied.day) ? [{
    id: `o${recordId('cart', emptied.at).slice(0, 20)}`, day: emptied.day, store: STORE?.name ?? 'Instacart', fromCart: true,
    items: emptied.rows.slice(0, MAX_BOUGHT).map((r) => ({ product: productId(nameKey(r.name)), name: named(r.name), quantity: tenth(r.quantity), unit: r.unit, paidCents: null })),
  }] : [];
  const past = [...listed, ...[...orders].sort((a, b) => when(b).localeCompare(when(a))).map((o) => ({
    id: `o${recordId(o.source, o.ref).slice(0, 20)}`, day: o.day, store: plain(o.store, MAX_STORE), fromCart: false,
    items: o.items.slice(0, MAX_BOUGHT).map((i) => ({
      product: productId(nameKey(i.name)), name: plain(i.name, MAX_NAME), quantity: tenth(i.quantity), unit: i.unit === 'lb' ? 'lb' as const : 'each' as const, paidCents: i.paidCents,
    })),
  }))].slice(0, MAX_ORDERS);
  while (Buffer.byteLength(JSON.stringify(past), 'utf8') > MAX_STATE_BYTES - 100) past.pop();
  return past;
}

/** How long a settled change is still shown: long enough to be seen. */
const SHOWN_MS = { done: 15 * 60_000, failed: 24 * 3_600_000 };

/** The cart as the tablet is told it: the rows as last read, and what tablets asked of it and how far it is. Pure. */
function cartOf(x: FeedInputs['cart'], nowMs: number, product: (key: string) => string | null): NonNullable<HouseGroceries['cart']> {
  const c = x.cart;
  const rows = (c?.rows ?? []).slice(0, MAX_CART_ROWS).map((r) => {
    const size = plain(r.size ?? '', MAX_SIZE + 1);
    return { id: rowId(r.item), product: product(nameKey(r.name)), name: named(r.name), size: size && size.length <= MAX_SIZE ? size : null, quantity: tenth(r.quantity), unit: r.unit };
  });
  const pending = x.changes.filter((a) => a.state === 'waiting' || a.state === 'sending'
    || ((a.state === 'done' || a.state === 'failed') && a.settledAt !== null && nowMs - Date.parse(a.settledAt) < SHOWN_MS[a.state]))
    .slice(-MAX_PENDING).map((a) => ({
      change: a.id, do: 'set' as const, row: a.row, product: a.product, name: named(a.name), quantity: Math.min(999, Math.max(0, Math.round(a.quantity * 10) / 10)), unit: a.unit,
      state: a.state as 'waiting' | 'sending' | 'done' | 'failed', why: a.state === 'failed' ? plain(a.why ?? '', MAX_WHY) || 'It did not work.' : null,
    }));
  return { readAt: c?.readAt ? seconds(c.readAt) : null, state: c?.readAt ? c.state : c?.state === 'failed' ? 'failed' : 'never', rows: c?.readAt ? rows : [], pending };
}

/** Everything the tablet is told. Pure. */
export function project(x: FeedInputs): Feed {
  const today = homeDay(x.nowMs);
  const house = knownProducts(x.orders), all = [...house.values()];
  const known = new Map<string, Known1>();
  for (const k of all) {
    const r = x.store.get(k.key);
    known.set(k.key, { key: k.key, name: k.name, unit: k.unit, store: r?.product ?? null, price: priceOf(k, r, today, x.nowMs) });
  }
  const fromStore = (r: ShelfRecord): string | null => {
    if (!r.listed) return null;
    const key = nameKey(r.listed.product.name), at = shelfPrice(r.listed, r.askedAt, today, x.nowMs);
    if (!known.has(key)) known.set(key, { key, name: r.listed.product.name, unit: at?.unit ?? 'each', store: r.listed.product, price: at?.price ?? null });
    return key;
  };

  const shown = new Set<string>();   // keys that something names, so they must be among the products
  const use = (key: string): string => { shown.add(key); return productId(key); };
  const items: Feed['items'] = new Map();
  let plan: HouseGroceries['plan'] = null, later: HouseGroceries['later'] = [];
  const needs = new Map<string, Plan['list'][number]>();   // when the plan says a thing is needed, by key
  // A shop that is over is nobody's plan.
  if (x.plan && x.plan.day >= today && (x.plan.plan || x.plan.status === 'running')) {
    const { day } = x.plan, shop = x.shop?.day === day ? x.shop : null, bySku = new Map(x.shelf.map((r) => [r.sku, r]));
    const rows = (x.plan.plan?.items ?? []).flatMap((i): HouseItem[] => {
      const key = keyOf(i);
      if (i.sku && bySku.has(i.sku)) fromStore(bySku.get(i.sku)!);
      const id = itemId(day, key), mine = shop?.edits[id];
      if (items.has(id)) return [];
      const own = house.get(key), instead = i.shortLife?.instead ? nameKey(i.shortLife.instead) : null;
      const swap = instead && known.has(instead) ? instead : null;
      items.set(id, { item: i, swaps: new Set([key, ...(swap ? [swap] : []), ...(own ? kinOf(own, all).map((o) => o.key) : [])]) });
      const chosen = mine?.product && known.has(mine.product) ? mine.product : key, p = known.get(chosen);
      const section = sectionOf(i), swapped = chosen !== key;
      // Waiting for a sale was said of the product itself, not of one a person put in its place.
      const when = whenOf(swapped ? { ...i, waitForSale: false } : i), onSale = !!p?.price && !p.price.dated && p.price.nowCents < p.price.regularCents;
      needs.set(key, i);
      return [{
        id, product: p ? use(chosen) : null, name: plain(p?.name ?? i.name, MAX_NAME), section,
        in: mine?.in ?? (section !== 'maybe' && i.kind !== 'idea' && (!when.wait || onSale)),
        quantity: tenth(mine?.quantity ?? (swapped && p?.unit !== (i.unit ?? 'each') ? 1 : i.buyAhead?.quantity ?? i.quantity ?? 1)),
        unit: p?.unit ?? (i.unit === 'lb' ? 'lb' : 'each'), why: i.why ? plain(i.why, MAX_WHY) : null,
        keepsDays: swapped ? null : i.shortLife?.keepsDays ?? null, swap: !swapped && swap ? use(swap) : null, weeks: i.buyAhead?.weeks ?? null, new: i.kind === 'idea', ...when,
      }];
    }).sort((a, b) => ORDER.indexOf(a.section) - ORDER.indexOf(b.section)).slice(0, MAX_ITEMS);
    for (const l of x.plan.plan?.list ?? []) needs.set(nameKey(l.name), l);
    const other = x.plan.plan ? openSuggestion(x.plan.plan, shop) : null, why = plain(other?.why ?? '', MAX_WHY);
    later = laterShops(day, x.findings?.day === day ? x.findings : null, x.plan.plan?.items ?? []).map((s) => ({ day: s.day, due: s.due.filter((k) => known.has(k)).map(use) }));
    plan = {
      day, state: x.plan.status === 'running' ? 'making' : 'ready', headline: x.plan.plan ? plain(x.plan.plan.headline, 200) || null : null,
      listed: shop?.listed ?? false, items: rows, suggest: other && why && other.day !== day && other.day >= today ? { day: other.day, why } : null,
    };
  }

  const lines = new Map(x.list.slice(0, MAX_LINES).map((l) => [lineId(l.name), l]));
  const list = [...lines].map(([id, l]) => {
    const key = nameKey(l.name);
    return { id, product: known.has(key) ? use(key) : null, name: plain(l.name, MAX_NAME), quantity: tenth(l.quantity), unit: l.unit === 'lb' ? 'lb' as const : 'each' as const, addedAt: seconds(l.addedAt), ...whenOf(needs.get(key)) };
  });
  const cart = cartOf(x.cart, x.nowMs, (key) => (known.has(key) ? use(key) : null));
  const looks = x.looks.slice(0, MAX_LOOKS).map((l) => ({
    id: l.id, text: plain(l.text, 80), state: l.state,
    products: l.state === 'done' ? [...new Set(l.found.flatMap((r) => { const key = fromStore(r); return key ? [use(key)] : []; }))].slice(0, MAX_FOUND) : [],
  }));

  // Every one named above, then the rest of what the house buys, the most often first.
  const said = new Map((x.findings?.products ?? []).map((p) => [p.key, p]));
  const often = [...all].sort((a, b) => (said.get(b.key)?.weeks_bought ?? 0) - (said.get(a.key)?.weeks_bought ?? 0) || a.name.localeCompare(b.name)).map((k) => k.key);
  const keys = [...new Set([...shown, ...often])].slice(0, MAX_PRODUCTS), given = new Set(keys);
  const products = keys.map((key): HouseProduct => {
    const k = known.get(key)!, f = said.get(key), own = house.get(key), size = plain(k.store?.size ?? '', MAX_SIZE + 1);
    return {
      id: productId(key), name: plain(k.name, MAX_NAME), size: size && size.length <= MAX_SIZE ? size : null,
      usualCents: f?.usual_cents ?? null, bestCents: f?.best_cents ?? null,
      nowCents: k.price?.nowCents ?? null, nowAt: k.price ? seconds(k.price.at) : null, dated: k.price?.dated ?? false,
      // Beside an old price, the store's own would read as today's.
      regularCents: k.price && !k.price.dated ? k.price.regularCents : null, saleEnds: k.price && !k.price.dated ? k.price.saleEnds : null,
      // One kept from another store would be refused by the tablets' side, and the whole feed with it.
      picture: k.store?.picture && isPicture(PICTURES, k.store.picture) ? k.store.picture : null, weeksBought: f?.weeks_bought ?? 0, weeks: f?.weeks ?? 0, lastBought: own?.bought ?? null,
      kin: own ? kinOf(own, all).filter((o) => given.has(o.key)).map((o) => productId(o.key)) : [],
    };
  });
  return { state: { version: 1, plan, list, products, looks, later, cart }, past: pastOrders(x.orders, x.cart.cart?.emptied ?? null), products: new Map([...known].map(([key, k]) => [productId(key), k])), items, lines, itemOf: (id) => [id, x.shop?.movedIds[id]].find((i) => i !== undefined && items.has(i)) };
}

export async function readFeed(db: Firestore, nowMs: number): Promise<Feed> {
  const plan = await currentPlan(db);
  const [orders, store, shelf, list, looks, findings, shop, cart] = await Promise.all([
    readOrders(db), readStoreProducts(db), readShelf(db), readList(db), recentLooks(db, MAX_LOOKS, nowMs), plan ? readFindings(db, plan.day) : null, plan ? readShop(db, plan.day) : null, readCart(db),
  ]);
  return project({ orders, store, shelf, findings, plan, shop, list, looks, nowMs, cart });
}

const TRIES = 6;
const current = (db: Firestore) => db.collection(COL.groceryFeed).doc('current');
const past = (db: Firestore) => db.collection(COL.groceryFeed).doc('orders');
const digestOf = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const revisionOf = (d: DocumentSnapshot): number => (d.get('revision') as number | undefined) ?? 0;

/** Build the feed again and keep it, at the next revision when anything in it changed. Two at once can't leave an old one on
 *  top: each says it is asking before it reads, and one that finds another has asked since reads again. */
export async function refreshFeed(db: Firestore, nowMs: number): Promise<string> {
  const ref = current(db);
  await ref.set({ asked: FieldValue.increment(1) }, { merge: true });
  for (let n = 0; n < TRIES; n += 1) {
    const asked = (await ref.get()).get('asked') as number;
    const feed = await readFeed(db, nowMs), bought = digestOf(feed.past);
    const body = await db.runTransaction(async (tx) => {
      const [doc, was] = await tx.getAll(ref, past(db)) as [DocumentSnapshot, DocumentSnapshot];
      if (doc.get('asked') !== asked) return null;
      const same = was.get('digest') === bought, orders = feed.past.length ? revisionOf(was) + (same ? 0 : 1) : null;
      const state = { ...feed.state, orders }, digest = digestOf(state);
      if (doc.get('digest') === digest) return doc.get('body') as string;
      const revision = revisionOf(doc) + 1;
      const next = JSON.stringify(TellSchema.parse({ ...state, revision, at: seconds(new Date(nowMs).toISOString()) }));
      if (Buffer.byteLength(next, 'utf8') > MAX_STATE_BYTES) throw new Error('groceries: the feed is over its limit');
      // Together, so the revision the feed names is always there to be asked for.
      if (orders !== null && !same) tx.set(past(db), { revision: orders, digest: bought, body: JSON.stringify(OrdersSchema.parse({ version: 1, revision: orders, orders: feed.past })) });
      tx.set(ref, { asked, revision, digest, body: next });
      return next;
    });
    if (body !== null) return body;
  }
  throw new Error('groceries: the feed kept changing while it was built');
}

/** The feed as last kept; built now if it never was. */
export async function keptFeed(db: Firestore, nowMs: number): Promise<string> {
  return ((await current(db).get()).get('body') as string | undefined) ?? refreshFeed(db, nowMs);
}

/** The past orders as last kept with the feed. Null when there are none. */
export async function keptOrders(db: Firestore): Promise<string | null> {
  return ((await past(db).get()).get('body') as string | undefined) ?? null;
}
