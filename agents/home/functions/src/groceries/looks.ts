// A store search someone typed on the tablet: the only reader and writer of `storeLooks`. Asking writes the search down, and the
// write is what runs it (entry/groceries.ts). What we already hold is searched first, as its names have the brand the store's
// list leaves out; then the store's own list, asking about only the few that fit.
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { MAX_FOUND } from '../contracts/house-groceries-v1';
import { COL } from '../firestore/collections';
import { politely } from '../prices/refresh';
import { readShelf, ShelfRecordSchema, type ShelfRecord } from '../prices/shelf';
import type { Store } from '../prices/kind';
import { brandless, candidates, catalogueOf, wordsOf } from '../prices/words';

/** Searches in a day. Enough for anyone shopping, and a stuck button can't keep asking the store. */
export const MAX_A_DAY = 40;
const DAY_MS = 24 * 3_600_000;
const KEEP_MS = 30 * DAY_MS;
/** Of the store's list, how many to ask about: each takes a second or two, and someone is waiting. */
const ASK = 8;
/** The same, in all, when a brand has to be looked for: most of those asked about turn out to be another's. */
const ASK_BRAND = 14;
/** One still looking after this has been lost. */
const LOST_MS = 5 * 60_000;

const LookSchema = z.object({
  id: z.string(), text: z.string(), state: z.enum(['looking', 'done', 'failed']), at: z.instanceof(Timestamp), expireAt: z.instanceof(Timestamp), found: z.array(ShelfRecordSchema),
});
export type Look = Pick<z.infer<typeof LookSchema>, 'id' | 'text' | 'state' | 'found'>;
const ref = (db: Firestore, id: string) => db.collection(COL.storeLooks).doc(id);

/** Write a search down. False when there have been too many today. Asking again with the same id is the same search. */
export async function askLook(db: Firestore, id: string, text: string, nowMs: number): Promise<boolean> {
  if ((await ref(db, id).get()).exists) return true;
  const today = await db.collection(COL.storeLooks).where('at', '>', Timestamp.fromMillis(nowMs - DAY_MS)).count().get();
  if (today.data().count >= MAX_A_DAY) return false;
  await ref(db, id).set({ id, text, state: 'looking', at: Timestamp.fromMillis(nowMs), expireAt: Timestamp.fromMillis(nowMs + KEEP_MS), found: [] });
  return true;
}

export async function recentLooks(db: Firestore, most: number, nowMs: number): Promise<Look[]> {
  const snap = await db.collection(COL.storeLooks).orderBy('at', 'desc').limit(most).get();
  return snap.docs.map((d) => LookSchema.parse(d.data())).map((l) => (l.state === 'looking' && nowMs - l.at.toMillis() > LOST_MS ? { ...l, state: 'failed' } : l));
}

/** Whether a name has every word typed. */
const fits = (name: string, want: string[]): boolean => { const has = wordsOf(name); return want.every((w) => has.includes(w)); };

/** What we hold whose name has every word typed. Pure. */
export function heldMatches(held: ShelfRecord[], text: string): ShelfRecord[] {
  const want = wordsOf(text);
  return !want.length ? [] : held.flatMap((r) => {
    return r.listed && fits(r.listed.product.name, want) ? [{ r, size: wordsOf(r.listed.product.name).length }] : [];
  }).sort((a, b) => a.size - b.size).map((x) => x.r);
}

export async function runLook(db: Firestore, id: string, text: string, store: Pick<Store, 'departments' | 'listing'>, now: () => number, pause = politely): Promise<{ found: number; failed: boolean }> {
  try {
    const found = heldMatches(await readShelf(db), text).slice(0, MAX_FOUND);
    const have = new Set(found.map((r) => r.sku));
    const list = catalogueOf((await store.departments()).flatMap((d) => d.addresses));
    const want = wordsOf(text);
    let left = ASK_BRAND;
    const askAbout = async (skus: string[], most: number, right: (name: string) => boolean): Promise<void> => {
      for (const sku of skus.filter((x) => !have.has(x)).slice(0, Math.min(most, left))) {
        if (found.length >= MAX_FOUND) return;
        left -= 1;
        have.add(sku);
        await pause();
        const listed = await store.listing(sku);
        if (listed && (listed.product.each || listed.product.pound) && right(listed.product.name)) found.push({ sku, askedAt: new Date(now()).toISOString(), listed });
      }
    };
    const named = candidates(list, text, ASK + have.size, true);
    await askAbout(named, ASK, () => true);
    // Few or none by that name: it may be a brand. Only what carries every word in its full name is shown.
    if (named.length < ASK) await askAbout(brandless(list, text, ASK_BRAND + have.size), ASK_BRAND, (name) => fits(name, want));
    await ref(db, id).update({ state: 'done', found: found.map((r) => ShelfRecordSchema.parse(r)) });
    return { found: found.length, failed: false };
  } catch (err) {
    await ref(db, id).update({ state: 'failed', found: [] });
    if (process.env.VITEST !== 'true') console.warn('store search failed', (err as Error)?.message);
    return { found: 0, failed: true };
  }
}
