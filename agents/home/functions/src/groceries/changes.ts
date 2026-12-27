// What a person did on the tablet, acted on once. A change says how things should be, so acting twice is safe; its answer is
// kept by its id, so the same change sent again gets the same answer and does nothing (`groceryChanges`).
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { MAX_LINES, ResultSchema, type Change, type Result } from '../contracts/house-groceries-v1';
import { COL } from '../firestore/collections';
import { addToList, leaveList, readList, setQuantity } from '../shopping/list';
import { pieceLb } from '../prices/price';
import { nameKey } from '../shopping/item';
import { askCart } from './cart';
import { productId, readFeed, refreshFeed, type Feed } from './feed';
import { askLook } from './looks';
import { moveShop } from './move';
import { editShop, type Edit } from './shop';

/** Long past any time the Pi could still be sending one again. */
const KEEP_MS = 60 * 24 * 3_600_000;
type Outcome = 'done' | 'gone' | 'invalid' | 'limit';

async function act(db: Firestore, c: Change, feed: Feed, nowMs: number): Promise<Outcome> {
  const day = feed.state.plan?.day;
  const edit = async (id: string, change: (e: Edit) => Edit): Promise<Outcome> => {
    await editShop(db, day!, (s) => ({ ...s, edits: { ...s.edits, [id]: change(s.edits[id] ?? {}) } }));
    return 'done';
  };
  switch (c.do) {
    case 'set': {
      const id = feed.itemOf(c.item);
      return id ? edit(id, (e) => ({ ...e, in: c.in, quantity: c.quantity })) : 'gone';
    }
    case 'swap': {
      const id = feed.itemOf(c.item), item = id && feed.items.get(id), to = feed.products.get(c.product);
      if (!id || !item || !to) return 'gone';
      if (!item.swaps.has(to.key)) return 'invalid';
      const was = feed.state.plan!.items.find((i) => i.id === id);
      // Two of one thing is no two pounds of another.
      return edit(id, ({ quantity, ...e }) => ({ ...e, product: to.key, ...(quantity !== undefined && was?.unit === to.unit ? { quantity } : {}) }));
    }
    case 'to_list': {
      if (!day || c.day !== day) return 'gone';
      const wanted = feed.state.plan!.items.filter((i) => i.in), needed = new Set((await readList(db)).map((l) => nameKey(l.name)));
      const fresh = new Set(wanted.map((i) => nameKey(i.name)).filter((k) => !needed.has(k)));
      if (needed.size + fresh.size > MAX_LINES) return 'limit';
      for (const i of wanted) await addToList(db, { name: i.name, quantity: i.quantity, unit: i.unit }, nowMs);
      await editShop(db, day, (s) => ({ ...s, listed: true }));
      return 'done';
    }
    case 'want': {
      const p = c.product === null ? null : feed.products.get(c.product);
      if (p === undefined) return 'gone';
      const name = p?.name ?? c.name, needed = await readList(db);
      if (needed.length >= MAX_LINES && !needed.some((l) => nameKey(l.name) === nameKey(name))) return 'limit';
      await addToList(db, { name, quantity: c.quantity, unit: p?.unit ?? 'each' }, nowMs);
      return 'done';
    }
    case 'line': {
      const line = feed.lines.get(c.line);
      if (!line) return 'gone';
      const there = c.quantity === 0 ? await leaveList(db, line.name, 'removed', nowMs) : await setQuantity(db, line.name, c.quantity, nowMs);
      return there ? 'done' : 'gone';
    }
    case 'day':
      return (await moveShop(db, c.day, nowMs)) ? 'done' : 'invalid';
    case 'look':
      return (await askLook(db, c.id, c.text, nowMs)) ? 'done' : 'limit';
    case 'cart_set': {
      // Kept here and made in the cart by the next run of the cart task (cart.ts).
      const key = (c.product === null ? undefined : feed.products.get(c.product)?.key) ?? nameKey(c.name);
      return askCart(db, c, key, nowMs, pieceLb(feed.products.get(productId(key))?.store ?? null));
    }
  }
}

/** Act on each in order and answer each. Throws when the store of record can't be reached, which settles nothing: the Pi sends
 *  them again, and those already settled are answered from what is kept. */
export async function applyChanges(db: Firestore, changes: Change[], nowMs: number): Promise<Result[]> {
  const results: Result[] = [];
  let acted = false;
  for (const c of changes) {
    const ref = db.collection(COL.groceryChanges).doc(c.id), kept = await ref.get();
    if (kept.exists) { results.push(ResultSchema.parse(kept.get('result'))); continue; }
    // Read again for each, so one change sees what the one before it did.
    const outcome = await act(db, c, await readFeed(db, nowMs), nowMs);
    const result = ResultSchema.parse(outcome === 'done' ? { id: c.id, state: 'done' } : { id: c.id, state: 'refused', reason: outcome });
    await ref.set({ result, do: c.do, at: Timestamp.fromMillis(nowMs), expireAt: Timestamp.fromMillis(nowMs + KEEP_MS) });
    results.push(result);
    acted = true;
  }
  if (acted) await refreshFeed(db, nowMs);
  return results;
}
