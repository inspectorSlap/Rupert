// The day of the next shop: the only reader and writer of `groceryDay`. Code keeps it about a week after the last shop. Rupert
// may suggest another day (plan.ts), and only a person moves it there. Writing the day is what asks for
// the script's findings for it: analysis/main.py runs on the write, and its findings ask for a plan.
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import { homeDay } from '../platform/home';
import { readOrders, type Order } from '../shopping/history';
import { nameKey } from '../shopping/item';
import { WEEK } from './plan-shape';

/** Fewer products than this is picking something up, not the week's shop. The smallest shop in the first three months had 18. */
export const MAIN_SHOP = 12;
/** How far ahead a person may put the shop. */
export const MAX_AHEAD_DAYS = 14;

const DaySchema = z.strictObject({
  day: z.iso.date(), by: z.enum(['code', 'person']),
  /** The last shop known when the day was set. A newer one means that this shop has happened. */
  after: z.iso.date().nullable(),
  /** Makes asking again for the same day a change, so the script runs again. */
  askedAt: z.instanceof(Timestamp),
});
export type ShopDay = Omit<z.infer<typeof DaySchema>, 'askedAt'>;

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The last day the house did a week's shop. Pure. */
export function lastShop(orders: Order[]): string | null {
  const held = new Map<string, Set<string>>();
  for (const o of orders) {
    const day = held.get(o.day) ?? new Set<string>();
    o.items.forEach((i) => day.add(nameKey(i.name)));
    held.set(o.day, day);
  }
  return [...held].filter(([, keys]) => keys.size >= MAIN_SHOP).map(([day]) => day).sort().at(-1) ?? null;
}

/** The day kept stands until a newer shop is known. One that passes with no order recorded is taken to have happened, as
 *  orders reach us late, and the next is a week after it. Pure. */
export function nextShopDay(kept: ShopDay | null, last: string | null, today: string): ShopDay {
  const stands = kept !== null && (last === null || (kept.after !== null && last <= kept.after));
  const from = stands ? kept.day : last === null ? today : addDays(last, WEEK);
  let day = from;
  while (day < today) day = addDays(day, WEEK);
  return { day, by: stands && day === kept.day ? kept.by : 'code', after: last };
}

const next = (db: Firestore) => db.collection(COL.groceryDay).doc('next');

export async function readShopDay(db: Firestore): Promise<ShopDay | null> {
  const doc = await next(db).get();
  if (!doc.exists) return null;
  const { askedAt: _, ...kept } = DaySchema.parse(doc.data());
  return kept;
}

export async function setShopDay(db: Firestore, day: ShopDay, nowMs: number): Promise<void> {
  await next(db).set(DaySchema.parse({ ...day, askedAt: Timestamp.fromMillis(nowMs) }));
}

/** Each night: settle which day is next, and ask for its findings. Nothing new since the last plan makes no new plan. The first
 *  time there is no day kept, and the day of a plan already made stands. */
export async function askNightly(db: Firestore, nowMs: number): Promise<ShopDay> {
  const [kept, orders] = await Promise.all([readShopDay(db), readOrders(db)]);
  const last = lastShop(orders), today = homeDay(nowMs);
  const planned = kept ? null : (await db.collection(COL.groceryPlans).where('day', '>=', today).orderBy('day').limit(1).get()).docs[0]?.get('day') as string | undefined;
  const day = planned ? { day: planned, by: 'code' as const, after: last } : nextShopDay(kept, last, today);
  await setShopDay(db, day, nowMs);
  return day;
}
