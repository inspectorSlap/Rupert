// What analysis/weekly_needs.py found for one shop, as it hands it over (`--json`). Pure.
import { createHash } from 'node:crypto';
import { z } from 'zod';

const Ref = z.string().regex(/^p\d+$/);
const Cents = z.number().int().min(0).nullable();
const Count = z.number().int().min(0);
const Tally = z.strictObject({ planned: Count, bought: Count });

export const ProductSchema = z.strictObject({
  ref: Ref, name: z.string().min(1), key: z.string().min(1),
  /** stocked: the last purchase should outlast the week. stopped: it had a pattern, then went quiet. few: bought too seldom
   *  to have one. */
  status: z.enum(['probably', 'maybe', 'unlikely', 'stocked', 'stopped', 'few']),
  score: z.number().min(0).max(1).nullable(),
  weeks_bought: Count, weeks: Count, last_bought: z.iso.date(), days_since: Count, usual_gap_days: z.number().positive().nullable(),
  /** What a week that has any of it usually buys. */
  quantity: z.number().positive(), unit: z.string().nullable(),
  usual_cents: Cents, best_cents: Cents, times_on_sale: Count,
  /** In findings saved before 2026-12-28. Nothing reads it: a word list decided it, and Rupert judges what keeps himself. */
  keeps: z.boolean().optional(),
});
export type Product = z.infer<typeof ProductSchema>;

export const FindingsSchema = z.strictObject({
  /** The day of the shop. */
  day: z.iso.date(), first_order: z.iso.date(), last_order: z.iso.date(), trips: z.number().int().positive(),
  products: z.array(ProductSchema).min(1).max(1500),
  recent_orders: z.array(z.strictObject({ day: z.iso.date(), refs: z.array(Ref) })),
  second_trips: z.strictObject({ count: Count, items: Count, repeated: Count }),
  /** How the script would have done on past weeks. */
  record: z.strictObject({ weeks: Count, levels: z.strictObject({ probably: Tally, maybe: Tally }), bought_again: Count, caught: Count }),
}).superRefine((f, ctx) => {
  const refs = new Set(f.products.map((p) => p.ref));
  if (refs.size !== f.products.length) ctx.addIssue({ code: 'custom', message: 'two products share a ref' });
  if (f.recent_orders.some((o) => o.refs.some((r) => !refs.has(r)))) ctx.addIssue({ code: 'custom', message: 'an order names an unknown product' });
});
export type Findings = z.infer<typeof FindingsSchema>;

export const needed = (f: Findings): Product[] => f.products.filter((p) => p.status === 'probably' || p.status === 'maybe');
/** A line of the family's list, and the home's calendar day it was added. */
export interface OnList { name: string; quantity: number; unit: string | null; added: string }
/** The same findings for the same list need no second plan, unless what else bears on it (`market`) has changed. */
export const findingsHash = (f: Findings, list: OnList[], market: unknown = null): string =>
  createHash('sha256').update(JSON.stringify([FindingsSchema.parse(f), list.map((l) => [l.name, l.quantity, l.unit, l.added]).sort(), market])).digest('hex').slice(0, 32);
