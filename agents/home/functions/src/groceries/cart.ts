// The household's Instacart cart, which is their list. A Claude cloud task on their own plan, with Instacart's
// cart tool only, reads it and sends it here (`POST /cart`); we keep it, settle what we asked of it before, and answer with the one
// cart call to make now. The task decides nothing. A call may add a thing or raise how many; lower or remove a row only for a
// `cart_set` a person made on a tablet for that row; and take back only what the task added itself. Nothing here clears the cart,
// checks out, orders, or names the address, the store or the delivery. `groceryCart` is the cart, `cartChanges` what was asked.
// `nextCall` and `settle` are pure; the rest is their reading and writing.
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { MAX_PENDING, type Change } from '../contracts/house-groceries-v1';
import { COL } from '../firestore/collections';
import { homeDay } from '../platform/home';
import { plainly } from '../prices/shelf';
import { wordsOf } from '../prices/words';
import { nameKey, recordId } from '../shopping/item';

/** The cart tool takes whole numbers to 100. */
const MOST = 100;
/** A call not seen through by its own run in this long was lost with it, and another run may settle it. */
const LOST_MS = 10 * 60_000;
/** A run that was started reads the cart within a minute. After this long without a read, a change may start another. */
const SLOW_MS = 2 * 60_000;
const DAY_MS = 24 * 3_600_000;
/** What was settled stays this long, for the tablet to show and the same id to be answered the same. */
const KEEP_MS = 2 * DAY_MS;
/** What is still to do is kept until it is done. */
const WAIT_MS = 30 * DAY_MS;

export const CartRowSchema = z.strictObject({
  item: z.string().min(1).max(40), name: z.string().max(400), size: z.string().max(80).nullable(), quantity: z.number().min(0).max(999), unit: z.enum(['each', 'lb']),
});
export type CartRow = z.infer<typeof CartRowSchema>;
/** What a call is meant to leave in the cart, so the next read can say whether it did. */
const AimSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('set'), item: z.string(), target: z.int().min(0).max(MOST), mode: z.enum(['exact', 'atLeast', 'atMost']), was: z.number() }),
  z.strictObject({ kind: z.literal('quick'), query: z.string(), quantity: z.int().min(1).max(MOST) }),
]);
type Aim = z.infer<typeof AimSchema>;
export const STATES = ['waiting', 'sending', 'done', 'failed', 'replaced'] as const;
export const AskedSchema = z.strictObject({
  id: z.string(), at: z.string(), row: z.string().nullable(), item: z.string().nullable(), product: z.string().nullable(), key: z.string(),
  name: z.string(), quantity: z.number(), unit: z.enum(['each', 'lb']), state: z.enum(STATES), why: z.string().nullable(), aim: AimSchema.nullable(),
  settledAt: z.string().nullable(), expireAt: z.instanceof(Timestamp),
  /** How many that weight is, for a thing asked for in pounds: the cart takes only a count. Null when not known. */
  pieces: z.int().min(1).max(MOST).nullable().default(null),
});
export type Asked = z.infer<typeof AskedSchema>;
const Held = z.strictObject({ item: z.string(), quantity: z.number() });
export const CartDocSchema = z.strictObject({
  readAt: z.string().nullable(), state: z.enum(['read', 'never', 'failed']), rows: z.array(CartRowSchema),
  /** The cart's last rows before it emptied: the order went in, or it was cleared by hand. */
  emptied: z.strictObject({ at: z.string(), day: z.string(), rows: z.array(CartRowSchema) }).nullable(),
  /** What the task added, by the thing's key: all it may take back. */
  added: z.record(z.string(), Held),
  /** The cart's item for a thing, as last seen there, so it can be added again by its own id. */
  seen: z.record(z.string(), z.string()),
  /** The cart as it was when the last call was given, by item; the run that was given it; when. */
  issued: z.record(z.string(), z.number()).nullable(), run: z.string().nullable(), callAt: z.string().nullable(),
  /** When a run was started for a change and hasn't read the cart yet (cart-start.ts). */
  startedAt: z.string().nullable().default(null),
});
export type CartDoc = z.infer<typeof CartDocSchema>;
export const EMPTY: CartDoc = { readAt: null, state: 'never', rows: [], emptied: null, added: {}, seen: {}, issued: null, run: null, callAt: null, startedAt: null };

/** The cart call the task is to make, word for word. Never more than these two. */
export interface Call { item_updates: { product_id: string; quantity: number }[]; quick_add_search_queries: { query: string; quantity: number }[] }
export interface Settled { id: string; state: 'done' | 'failed'; why: string | null }

/** The id the tablet knows a cart row by, the same for as long as it is there. */
export const rowId = (item: string): string => `c${recordId('cart', item).slice(0, 20)}`;
const count = (q: number): number => (q <= 0 ? 0 : Math.min(MOST, Math.max(1, Math.round(q))));
/** How many of it the cart should hold. Null for a weight we can't turn into a count. A cart's own row is already a count. */
const wanted = (a: Asked): number | null => (a.quantity > 0 && a.unit === 'lb' && a.row === null ? a.pieces : count(a.quantity));
const words = (s: string): Set<string> => new Set(plainly(s));
const overlap = (a: string, b: string): number => { const x = words(a), y = words(b); let n = 0; for (const w of x) if (y.has(w)) n += 1; return n / Math.max(1, Math.min(x.size, y.size)); };

/** Whether a row is another product than the one asked for: a store product was named, and this has other words in its name.
 *  What a person typed names no product, so whatever Instacart finds for it will do. */
const another = (a: Asked, r: CartRow): boolean => a.product !== null && [...new Set(wordsOf(a.name))].sort().join(' ') !== [...new Set(wordsOf(r.name))].sort().join(' ');
const instead = (r: CartRow): string => `Instacart put in another one: ${Array.from(r.name).slice(0, 120).join('').trim()}.`;

/** Each read item as we keep it. The task copies the tool's items as they are; we take only these fields. Pure. */
export const ReadItemSchema = z.object({
  product_id: z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^[A-Za-z0-9_-]{1,40}$/)),
  name: z.string().min(1).max(400), size: z.string().max(80).nullable().optional(), quantity: z.number().min(0).max(999), quantity_type: z.string().max(40).nullable().optional(),
});
export const rowsOf = (items: z.infer<typeof ReadItemSchema>[]): CartRow[] => {
  const seen = new Set<string>();
  return items.flatMap((i) => {
    if (seen.has(i.product_id) || i.quantity <= 0) return [];
    seen.add(i.product_id);
    const unit = /lb|pound|weight/i.test(i.quantity_type ?? '') ? 'lb' as const : 'each' as const;
    return [{ item: i.product_id, name: i.name.trim(), size: i.size?.trim() || null, quantity: i.quantity, unit }];
  });
};

/** Whether the next read shows what each call was for. Pure. */
export function settle(rows: CartRow[], sending: Asked[], issued: Record<string, number>, added: CartDoc['added'], seen: CartDoc['seen']): Settled[] {
  const now = new Map(rows.map((r) => [r.item, r.quantity])), claimed = new Set<string>();
  return sending.map((a): Settled => {
    const aim = a.aim;
    if (!aim) return { id: a.id, state: 'failed', why: 'It was lost before it was sent.' };
    if (aim.kind === 'set') {
      const cur = now.get(aim.item) ?? 0;
      const ok = aim.mode === 'exact' ? cur === aim.target : aim.mode === 'atLeast' ? cur >= aim.target : cur <= aim.target;
      if (!ok) return { id: a.id, state: 'failed', why: 'The cart did not take it.' };
      if (aim.mode === 'atMost') delete added[a.key];
      else if (a.row === null) {
        const before = added[a.key]?.item === aim.item ? added[a.key]!.quantity : 0;
        added[a.key] = { item: aim.item, quantity: before + Math.max(0, cur - aim.was) };
        seen[a.key] = aim.item;
      }
      return { id: a.id, state: 'done', why: null };
    }
    // A quick add went to whatever Instacart found first: the row that grew and is most like what was asked for.
    const grew = rows.filter((r) => !claimed.has(r.item) && r.quantity > (issued[r.item] ?? 0))
      .map((r) => ({ r, like: overlap(aim.query, r.name) })).filter((x) => x.like > 0).sort((p, q) => q.like - p.like);
    const got = grew[0]?.r;
    if (!got) return { id: a.id, state: 'failed', why: 'Instacart found nothing by that name.' };
    claimed.add(got.item);
    added[a.key] = { item: got.item, quantity: got.quantity - (issued[got.item] ?? 0) };
    // It stays in the cart for a person to decide on, and is not taken for the right one next time.
    if (another(a, got)) return { id: a.id, state: 'failed', why: instead(got) };
    seen[a.key] = got.item;
    return { id: a.id, state: 'done', why: null };
  });
}

/** The one call that does what is waiting, from the cart as just read, and what is settled without one. A thing touched twice
 *  waits for the next call. Pure. */
export function nextCall(rows: CartRow[], waiting: Asked[], added: CartDoc['added'], seen: CartDoc['seen']): { call: Call | null; aims: Map<string, Aim>; now: Settled[] } {
  const qty = new Map(rows.map((r) => [r.item, r.quantity])), used = new Set<string>(), aims = new Map<string, Aim>(), now: Settled[] = [];
  const find = (a: Asked): CartRow | undefined => {
    return rows.find((r) => r.item === seen[a.key]) ?? rows.find((r) => nameKey(r.name) === a.key || nameKey(r.name) === nameKey(a.name))
      ?? rows.find((r) => r.item === added[a.key]?.item);
  };
  for (const a of waiting) {
    const target = wanted(a);
    if (target === null) { now.push({ id: a.id, state: 'failed', why: 'It is sold by weight, and what one weighs is not known. Add it on Instacart.' }); continue; }
    let aim: Aim;
    if (a.row !== null) {
      // A row a person set on a tablet: the only time a row is lowered or taken off.
      if (!a.item || !qty.has(a.item)) { now.push({ id: a.id, state: 'failed', why: 'It is no longer in the cart.' }); continue; }
      if (qty.get(a.item) === target) { now.push({ id: a.id, state: 'done', why: null }); continue; }
      aim = { kind: 'set', item: a.item, target, mode: 'exact', was: qty.get(a.item)! };
    } else if (target > 0) {
      const found = find(a), wrong = found && found.item !== seen[a.key] && another(a, found);
      // Another product went in for it before: more of that is no help. Its own id, once known, is.
      if (wrong && !seen[a.key]) { now.push({ id: a.id, state: 'failed', why: instead(found) }); continue; }
      const there = wrong ? undefined : found, cur = there ? qty.get(there.item)! : 0;
      if (cur >= target) { now.push({ id: a.id, state: 'done', why: null }); continue; }
      const item = there?.item ?? seen[a.key];
      aim = item ? { kind: 'set', item, target, mode: 'atLeast', was: cur } : { kind: 'quick', query: Array.from(a.name).slice(0, 80).join('').trim(), quantity: target };
    } else {
      // Take back what the task added, and nothing a person put there.
      const mine = added[a.key], cur = mine ? qty.get(mine.item) : undefined;
      if (!mine || cur === undefined) { delete added[a.key]; now.push({ id: a.id, state: 'done', why: null }); continue; }
      aim = { kind: 'set', item: mine.item, target: Math.max(0, cur - Math.round(mine.quantity)), mode: 'atMost', was: cur };
    }
    const touches = aim.kind === 'set' ? aim.item : `q:${nameKey(aim.query)}`;
    if (used.has(touches)) continue;
    used.add(touches);
    aims.set(a.id, aim);
  }
  const all = [...aims.values()];
  const call: Call = {
    item_updates: all.flatMap((m) => (m.kind === 'set' ? [{ product_id: m.item, quantity: m.target }] : [])),
    quick_add_search_queries: all.flatMap((m) => (m.kind === 'quick' ? [{ query: m.query, quantity: m.quantity }] : [])),
  };
  return { call: all.length ? call : null, aims, now };
}

const cartRef = (db: Firestore) => db.collection(COL.groceryCart).doc('current');
const asked = (db: Firestore) => db.collection(COL.cartChanges);

export async function readCart(db: Firestore): Promise<{ cart: CartDoc | null; changes: Asked[] }> {
  const [doc, snap] = await Promise.all([cartRef(db).get(), asked(db).get()]);
  return { cart: doc.exists ? CartDocSchema.parse(doc.data()) : null, changes: snap.docs.map((d) => AskedSchema.parse(d.data())).sort((a, b) => a.at.localeCompare(b.at)) };
}

async function inTx(tx: Transaction, db: Firestore): Promise<{ cart: CartDoc; open: Asked[] }> {
  const [doc, snap] = await Promise.all([tx.get(cartRef(db)), tx.get(asked(db).where('state', 'in', ['waiting', 'sending']))]);
  return { cart: doc.exists ? CartDocSchema.parse(doc.data()) : structuredClone(EMPTY), open: snap.docs.map((d) => AskedSchema.parse(d.data())).sort((a, b) => a.at.localeCompare(b.at)) };
}

/** Keep a cart_set from a tablet. `weighs`: the pounds one of it weighs. `gone` when the row it names was not in the cart as last read; `limit` when too many wait. */
export async function askCart(db: Firestore, c: Extract<Change, { do: 'cart_set' }>, key: string, nowMs: number, weighs: number | null = null): Promise<'done' | 'gone' | 'limit'> {
  return db.runTransaction(async (tx) => {
    const kept = await tx.get(asked(db).doc(c.id));
    if (kept.exists) return 'done';
    const { cart, open } = await inTx(tx, db);
    const row = c.row === null ? null : cart.rows.find((r) => rowId(r.item) === c.row);
    if (c.row !== null && !row) return 'gone';
    // A newer word on the same thing takes the place of one not yet started.
    const older = open.filter((o) => o.state === 'waiting' && ((c.row !== null && o.row === c.row) || o.key === key));
    if (open.length - older.length >= MAX_PENDING) return 'limit';
    for (const o of older) tx.update(asked(db).doc(o.id), { state: 'replaced', settledAt: new Date(nowMs).toISOString(), expireAt: Timestamp.fromMillis(nowMs + KEEP_MS) });
    tx.set(asked(db).doc(c.id), AskedSchema.parse({
      id: c.id, at: c.at, row: c.row, item: row?.item ?? null, product: c.product, key, name: c.name, quantity: c.quantity, unit: c.unit,
      state: 'waiting', why: null, aim: null, settledAt: null, expireAt: Timestamp.fromMillis(nowMs + WAIT_MS),
      pieces: c.unit === 'lb' && c.quantity > 0 && weighs ? count(c.quantity / weighs) : null,
    }));
    return 'done';
  });
}

/** Whether to start a run of the task now, noted as started if so. Not when nothing waits, nor when a run is about to read: one
 *  that was started and hasn't yet, or one that is making a call and reads again after it. */
export async function claimStart(db: Firestore, nowMs: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const { cart, open } = await inTx(tx, db);
    const within = (at: string | null, ms: number): boolean => at !== null && nowMs - Date.parse(at) <= ms;
    if (!open.some((a) => a.state === 'waiting') || within(cart.startedAt, SLOW_MS) || within(cart.callAt, LOST_MS)) return false;
    tx.set(cartRef(db), { ...cart, startedAt: new Date(nowMs).toISOString() });
    return true;
  });
}

/** Forget a start that didn't work, unless another has been noted since. */
export async function dropStart(db: Firestore, startedMs: number): Promise<void> {
  await db.runTransaction(async (tx) => {
    const { cart } = await inTx(tx, db);
    if (cart.startedAt === new Date(startedMs).toISOString()) tx.set(cartRef(db), { ...cart, startedAt: null });
  });
}

export type CartRead = { run: string; items: CartRow[] } | { run: string; failed: string };

/** A read from the task: keep it, settle what an earlier call was for, and give the next call, or null. */
export async function takeRead(db: Firestore, read: CartRead, nowMs: number): Promise<Call | null> {
  const at = new Date(nowMs).toISOString();
  return db.runTransaction(async (tx) => {
    const { cart, open } = await inTx(tx, db);
    const write = (a: Asked, change: Partial<Asked>): void => { tx.update(asked(db).doc(a.id), change); };
    const lost = cart.callAt !== null && nowMs - Date.parse(cart.callAt) > LOST_MS;
    if ('failed' in read) {
      tx.set(cartRef(db), { ...cart, state: 'failed', startedAt: null });
      return null;
    }
    const rows = read.items;
    if (!rows.length && cart.rows.length) cart.emptied = { at, day: homeDay(nowMs), rows: cart.rows };
    // Another run's call is settled only by that run, or once it is lost; meanwhile nothing new is asked.
    const mine = cart.run === null || cart.run === read.run || lost;
    const sending = open.filter((a) => a.state === 'sending');
    if (mine) {
      for (const s of settle(rows, sending, cart.issued ?? {}, cart.added, cart.seen)) {
        write(sending.find((a) => a.id === s.id)!, { state: s.state, why: s.why, settledAt: at, expireAt: Timestamp.fromMillis(nowMs + KEEP_MS) });
      }
    }
    for (const r of rows) { const k = nameKey(r.name); if (!cart.seen[k] && Object.keys(cart.seen).length < 2000) cart.seen[k] = r.item; }
    let call: Call | null = null;
    if (mine || !sending.length) {
      const next = nextCall(rows, open.filter((a) => a.state === 'waiting'), cart.added, cart.seen);
      for (const s of next.now) write(open.find((a) => a.id === s.id)!, { state: s.state, why: s.why, settledAt: at, expireAt: Timestamp.fromMillis(nowMs + KEEP_MS) });
      for (const [id, aim] of next.aims) write(open.find((a) => a.id === id)!, { state: 'sending', aim });
      call = next.call;
    }
    const issued = call ? Object.fromEntries(rows.map((r) => [r.item, r.quantity])) : mine ? null : cart.issued;
    tx.set(cartRef(db), CartDocSchema.parse({
      ...cart, readAt: at, state: 'read', rows, startedAt: null,
      issued, run: call ? read.run : mine ? null : cart.run, callAt: call ? at : mine ? null : cart.callAt,
    }));
    return call;
  });
}

/** What the task sends. Instacart's items are copied as they are; only the fields we use are read from them. */
export const CartLetterSchema = z.union([
  z.strictObject({ version: z.literal(1), run: z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/), items: z.array(ReadItemSchema).max(400) }),
  z.strictObject({ version: z.literal(1), run: z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/), failed: z.string().min(1).max(200) }),
]);
export const MAX_CART_LETTER = 262_144;
