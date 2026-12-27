// What a person changed on the plan for one shop: the only reader and writer of `groceryShops`. It is kept apart from the plan,
// so making the plan again for the same day keeps every tick, amount and swap.
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import type { Plan } from './plan-shape';

const EditSchema = z.strictObject({
  in: z.boolean().optional(), quantity: z.number().positive().max(999).optional(),
  /** The key of the product to buy in its place. */
  product: z.string().min(1).optional(),
});
export type Edit = z.infer<typeof EditSchema>;
const ShopSchema = z.strictObject({
  day: z.iso.date(), listed: z.boolean(), edits: z.record(z.string(), EditSchema),
  /** Another day Rupert suggested and a person said no to, with what couldn't wait at the time. */
  declined: z.strictObject({ day: z.iso.date(), needs: z.array(z.string()) }).nullable().default(null),
  /** The ids its items had before the shop was moved here, so a tick made meanwhile still finds its item. */
  movedIds: z.record(z.string(), z.string()).default({}),
});
export type Shop = z.infer<typeof ShopSchema>;

/** What can't wait for the shop, by name. */
export const needsOf = (p: Plan): string[] => [...p.items, ...p.list].filter((i) => i.neededBy).map((i) => i.name);
/** The day Rupert suggests, unless a person has said no to it and nothing more has become pressing since. Pure. */
export function openSuggestion(plan: Plan, shop: Shop | null): Plan['suggestedDay'] {
  const no = shop?.declined;
  return plan.suggestedDay && no?.day === plan.suggestedDay.day && needsOf(plan).every((n) => no.needs.includes(n)) ? null : plan.suggestedDay;
}

const ref = (db: Firestore, day: string) => db.collection(COL.groceryShops).doc(day);

export async function readShop(db: Firestore, day: string): Promise<Shop | null> {
  const doc = await ref(db, day).get();
  return doc.exists ? ShopSchema.parse(doc.data()) : null;
}

/** Change what is kept for a shop. `change` is given what is there and returns what should be. */
export async function editShop(db: Firestore, day: string, change: (shop: Shop) => Shop): Promise<void> {
  await db.runTransaction(async (tx) => {
    const doc = await tx.get(ref(db, day));
    tx.set(ref(db, day), ShopSchema.parse(change(doc.exists ? ShopSchema.parse(doc.data()) : { day, listed: false, edits: {}, declined: null, movedIds: {} })));
  });
}
