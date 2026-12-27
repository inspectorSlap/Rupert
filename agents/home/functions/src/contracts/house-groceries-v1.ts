// The house-groceries contract, version 1, as the publisher keeps it. The contract itself is the house's: Rupert-Surfaces
// protocol/groceries/house-groceries-v1.md, whose validator (validate.py) is the oracle in test/house-groceries.test.ts.
// Nothing leaves RupertHome for the tablet, and no change from it is acted on, without passing these schemas. Pure.
import { z } from 'zod';

export const MAX_STATE_BYTES = 262_144;
export const MAX_CHANGE_BYTES = 16_384;
export const MAX_ITEMS = 80;
export const MAX_LINES = 120;
export const MAX_PRODUCTS = 400;
export const MAX_LOOKS = 4;
export const MAX_FOUND = 12;
export const MAX_KIN = 4;
export const MAX_NAME = 200;
export const MAX_WHY = 160;
export const MAX_SIZE = 24;
export const MAX_LATER = 2;
export const MAX_DUE = 6;
export const MAX_ORDERS = 30;
export const MAX_BOUGHT = 150;
export const MAX_STORE = 40;
export const MAX_CART_ROWS = 150;
export const MAX_PENDING = 80;

/** Plain text of min..max code points: printable, trimmed, no controls or odd spaces. */
const text = (min: number, max: number) => z.string().refine(
  (s) => { const n = Array.from(s).length; return n >= min && n <= max && s === s.trim() && /^(?: |[^\p{C}\p{Z}])*$/u.test(s); },
  `plain text of ${min} to ${max} characters`,
);
const realDate = (s: string): boolean => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s); };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, 'a real date');
const moment = z.string().regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/).refine((s) => realDate(s.slice(0, 10)), 'a real UTC time');
const id = z.string().regex(/^[a-z][a-z0-9]{3,40}$/);
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const cents = z.int().min(0).max(1_000_000);
/** At most 999, to a tenth. */
const amount = (least: number) => z.number().min(least).max(999).refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-6, 'to a tenth');
const unit = z.enum(['each', 'lb']);
const distinct = (xs: string[]): boolean => new Set(xs).size === xs.length;

export const SECTIONS = ['check', 'fresh', 'ahead', 'usual', 'adds', 'maybe'] as const;

/** The one place the store's photos may come from: https, this host, and a file under this path. The house's gateway has the same
 *  setting (`pictures` in its groceries.json). */
export interface Pictures { host: string; path: string; file?: string }
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether an address is one of the store's photos. With no store, none is. */
export function isPicture(from: Pictures | null, address: string): boolean {
  const file = from?.file ?? '[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+){0,8}';
  return !!from && address.length <= 300 && new RegExp(`^https://${escaped(from.host)}${escaped(from.path)}${file}$`).test(address);
}

const productSchema = (pictures: Pictures | null) => z.strictObject({
  id, name: text(1, MAX_NAME), size: text(1, MAX_SIZE).nullable(),
  usualCents: cents.nullable(), bestCents: cents.nullable(), nowCents: cents.nullable(), nowAt: moment.nullable(), dated: z.boolean(),
  regularCents: cents.nullable(), saleEnds: day.nullable(),
  picture: z.string().refine((a) => isPicture(pictures, a), 'a photo of the store\'s').nullable(),
  weeksBought: z.int().min(0).max(5000), weeks: z.int().min(0).max(5000), lastBought: day.nullable(), kin: z.array(id).max(MAX_KIN),
}).refine((p) => !p.dated || (p.nowCents !== null && p.nowAt !== null), 'a dated price has a price and a date');
/** When a thing is needed, if not simply at the shop: by a day that can't wait for it, or only once it is on sale. */
const when = { by: day.nullable(), wait: z.boolean(), whenWhy: text(1, MAX_WHY).nullable() };
const oneWhen = (x: { by: string | null; wait: boolean; whenWhy: string | null }): boolean => !(x.wait && x.by !== null) && (x.whenWhy === null || x.wait || x.by !== null);
const ItemSchema = z.strictObject({
  id, product: id.nullable(), name: text(1, MAX_NAME), section: z.enum(SECTIONS), in: z.boolean(), quantity: amount(0.1), unit,
  why: text(1, MAX_WHY).nullable(), keepsDays: z.int().min(1).max(6).nullable(), swap: id.nullable(), weeks: z.int().min(2).max(52).nullable(), new: z.boolean(), ...when,
}).refine(oneWhen, 'needed by a day or waiting for a sale, not both, and no reason without one');
const LineSchema = z.strictObject({ id, product: id.nullable(), name: text(1, MAX_NAME), quantity: amount(0.1), unit, addedAt: moment, ...when }).refine(oneWhen, 'needed by a day or waiting for a sale, not both, and no reason without one');
const LookSchema = z.strictObject({ id: uuid, text: text(2, 80), state: z.enum(['looking', 'done', 'failed']), products: z.array(id).max(MAX_FOUND) })
  .refine((l) => l.state === 'done' || !l.products.length, 'only a finished look has products');

/** `never`: not read yet. `read`: as it was at `readAt`. `failed`: the last read did not work, and the rows are those of `readAt`. */
const CartSchema = z.strictObject({
  readAt: moment.nullable(), state: z.enum(['read', 'never', 'failed']),
  rows: z.array(z.strictObject({ id, product: id.nullable(), name: text(1, MAX_NAME), size: text(1, MAX_SIZE).nullable(), quantity: amount(0.1), unit }))
    .max(MAX_CART_ROWS).refine((xs) => distinct(xs.map((r) => r.id)), 'ids repeat'),
  pending: z.array(z.strictObject({
    change: uuid, do: z.literal('set'), row: id.nullable(), product: id.nullable(), name: text(1, MAX_NAME), quantity: amount(0), unit,
    state: z.enum(['waiting', 'sending', 'done', 'failed']), why: text(1, MAX_WHY).nullable(),
  }).refine((p) => p.why === null || p.state === 'failed', 'only a failed one says why'))
    .max(MAX_PENDING).refine((xs) => distinct(xs.map((p) => p.change)), 'ids repeat'),
}).refine((c) => (c.state === 'never') === (c.readAt === null) || c.state === 'failed', 'read when it says so')
  .refine((c) => c.readAt !== null || !c.rows.length, 'rows from a read');
export type HouseCart = z.infer<typeof CartSchema>;

/** The answer for a household whose store keeps its photos there; null when it has no store. */
export const stateSchemaFor = (pictures: Pictures | null) => z.strictObject({
  version: z.literal(1), revision: z.int().min(1), at: moment,
  plan: z.strictObject({
    day, state: z.enum(['ready', 'making']), headline: text(1, 200).nullable(), listed: z.boolean(),
    items: z.array(ItemSchema).max(MAX_ITEMS).refine((xs) => distinct(xs.map((i) => i.id)), 'ids repeat'),
    /** Another day Rupert suggests for the shop. Only a person moves it. */
    suggest: z.strictObject({ day, why: text(1, MAX_WHY) }).nullable(),
  }).refine((p) => p.suggest?.day !== p.day, 'the plan\'s own day is suggested').nullable(),
  list: z.array(LineSchema).max(MAX_LINES).refine((xs) => distinct(xs.map((l) => l.id)), 'ids repeat'),
  products: z.array(productSchema(pictures)).max(MAX_PRODUCTS).refine((xs) => distinct(xs.map((p) => p.id)), 'ids repeat'),
  looks: z.array(LookSchema).max(MAX_LOOKS),
  /** The shops after the next, and what is usually due then. A guess, and shown as one. */
  later: z.array(z.strictObject({ day, due: z.array(id).max(MAX_DUE).refine(distinct, 'ids repeat') })).max(MAX_LATER),
  /** The revision of the past orders (OrdersSchema), or null when there are none. */
  orders: z.int().min(1).nullable(),
  /** The Instacart cart as it was last read, and what tablets asked of it (2026-12-20). */
  cart: CartSchema.optional(),
}).superRefine((s, ctx) => {
  const known = new Set(s.products.map((p) => p.id));
  const named = [
    ...s.products.flatMap((p) => p.kin), ...(s.plan?.items ?? []).flatMap((i) => [i.product, i.swap]), ...s.list.map((l) => l.product), ...s.looks.flatMap((l) => l.products),
    ...s.later.flatMap((l) => l.due), ...(s.cart?.rows ?? []).map((r) => r.product),
  ];
  if (named.some((n) => n !== null && !known.has(n))) ctx.addIssue({ code: 'custom', message: 'a product is named and not given' });
  const days = [s.plan?.day ?? '', ...s.later.map((l) => l.day)];
  if (days.some((d, n) => n > 0 && d <= days[n - 1]!)) ctx.addIssue({ code: 'custom', message: 'later shops are out of order' });
});
export type HouseGroceries = z.infer<ReturnType<typeof stateSchemaFor>>;
export type HouseProduct = HouseGroceries['products'][number];
export type HouseItem = NonNullable<HouseGroceries['plan']>['items'][number];

/** What was bought before, newest first. `paidCents` is the whole line, null when not known. */
export const OrdersSchema = z.strictObject({
  version: z.literal(1), revision: z.int().min(1),
  orders: z.array(z.strictObject({
    id, day, store: text(1, MAX_STORE),
    /** The cart as it was last read before it emptied ("as it was on the list"), until the real order is imported (2026-12-20). */
    fromCart: z.boolean().optional(),
    items: z.array(z.strictObject({ product: id.nullable(), name: text(1, MAX_NAME), quantity: amount(0.1), unit, paidCents: cents.nullable() })).max(MAX_BOUGHT),
  })).max(MAX_ORDERS).refine((xs) => distinct(xs.map((o) => o.id)), 'ids repeat')
    .refine((xs) => xs.every((o) => (o.fromCart === undefined) === (xs[0]!.fromCart === undefined)), 'fromCart on every order or on none').refine((xs) => xs.every((o, n) => n === 0 || o.day <= xs[n - 1]!.day), 'not newest first'),
});
export type HouseOrders = z.infer<typeof OrdersSchema>;

const said = { id: uuid, at: moment };
export const ChangeSchema = z.discriminatedUnion('do', [
  z.strictObject({ ...said, do: z.literal('set'), item: id, in: z.boolean(), quantity: amount(0.1) }),
  z.strictObject({ ...said, do: z.literal('swap'), item: id, product: id }),
  z.strictObject({ ...said, do: z.literal('to_list'), day }),
  z.strictObject({ ...said, do: z.literal('want'), product: id.nullable(), name: text(1, MAX_NAME), quantity: amount(0.1) }),
  z.strictObject({ ...said, do: z.literal('line'), line: id, quantity: amount(0) }),
  z.strictObject({ ...said, do: z.literal('day'), day }),
  z.strictObject({ ...said, do: z.literal('look'), text: text(2, 80) }),
  /** Make the Instacart cart hold this many of a thing, 0 to take it off. `row`: the cart's row, as last read; null for an add. */
  z.strictObject({ ...said, do: z.literal('cart_set'), row: id.nullable(), product: id.nullable(), name: text(1, MAX_NAME), quantity: amount(0), unit }),
]);
export type Change = z.infer<typeof ChangeSchema>;
/** The letter changes come in. Each is read by itself (ChangeSchema), so one we don't know is refused and holds up no other. */
export const ChangesSchema = z.strictObject({
  version: z.literal(1), changes: z.array(z.looseObject({ id: uuid })).min(1).max(20).refine((xs) => distinct(xs.map((c) => c.id)), 'ids repeat'),
});
export const ResultSchema = z.union([
  z.strictObject({ id: uuid, state: z.literal('done') }),
  z.strictObject({ id: uuid, state: z.literal('refused'), reason: z.enum(['gone', 'invalid', 'limit']) }),
]);
export type Result = z.infer<typeof ResultSchema>;
