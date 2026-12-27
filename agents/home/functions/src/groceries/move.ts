// A person keeps the day of the shop or moves it. Moved, what they changed goes with it, and the script
// and Rupert work for the new day. Kept, the day he suggested isn't suggested again unless something else becomes pressing.
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { homeDay } from '../platform/home';
import { readOrders } from '../shopping/history';
import { addDays, lastShop, MAX_AHEAD_DAYS, setShopDay } from './day';
import { itemId, keyOf, refreshFeed } from './feed';
import { editShop, needsOf, readShop } from './shop';
import { carryPlan, currentPlan } from './store';

/** False when the day is one the shop can't be on. The day it is already on means keep it. */
export async function moveShop(db: Firestore, day: string, nowMs: number): Promise<boolean> {
  const today = homeDay(nowMs);
  if (!z.iso.date().safeParse(day).success || day < today || day > addDays(today, MAX_AHEAD_DAYS)) return false;
  const was = await currentPlan(db);
  if (was?.plan && was.day === day && was.plan.suggestedDay) {
    const declined = { day: was.plan.suggestedDay.day, needs: needsOf(was.plan) };
    await editShop(db, day, (s) => ({ ...s, declined }));
  }
  if (was?.plan && was.day !== day && was.day >= today) {
    const shop = await readShop(db, was.day);
    const ids = new Map(was.plan.items.map((i) => [itemId(was.day, keyOf(i)), itemId(day, keyOf(i))]));
    const moved = Object.fromEntries(Object.entries(shop?.edits ?? {}).flatMap(([id, e]) => (ids.has(id) ? [[ids.get(id)!, e]] : [])));
    // Moved twice, an id from the first day still leads to the last.
    const movedIds = { ...Object.fromEntries(Object.entries(shop?.movedIds ?? {}).flatMap(([id, to]) => (ids.has(to) ? [[id, ids.get(to)!]] : []))), ...Object.fromEntries(ids) };
    await editShop(db, day, (s) => ({ ...s, listed: shop?.listed ?? s.listed, edits: { ...s.edits, ...moved }, movedIds }));
    await carryPlan(db, was.plan, day, nowMs);
  }
  await setShopDay(db, { day, by: 'person', after: lastShop(await readOrders(db)) }, nowMs);
  await refreshFeed(db, nowMs);
  return true;
}
