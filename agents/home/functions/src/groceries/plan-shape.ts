// What a plan is, apart from how one is asked for (plan.ts), so reading a plan doesn't reach the lens. Pure.
import { z } from 'zod';

export const WEEK = 7;
export const MAX_AHEAD_WEEKS = 12;
/** Why he adds a product the house has bought. An idea is one it never has, so it alone comes without a ref. */
export const ADDED = ['need', 'goes_with', 'season', 'sale'] as const;
const KINDS = [...ADDED, 'idea'] as const;
export const CONFIDENCE = ['high', 'medium', 'low'] as const;

/** When a thing is needed, if not simply at the shop. Plans made before 2026-12-14 say nothing of it. */
const When = {
  /** It can't wait for the shop: the last day it is needed by. */
  neededBy: z.iso.date().nullable().default(null),
  /** Only worth buying when it is on sale. */
  waitForSale: z.boolean().default(false),
  whenWhy: z.string().nullable().default(null),
};

const ItemSchema = z.strictObject({
  key: z.string().nullable(),
  /** The store's number, for something the house has never bought. */
  sku: z.string().nullable().default(null),
  name: z.string(), from: z.enum(['script', 'rupert']),
  likely: z.enum(['probably', 'maybe', ...CONFIDENCE]), why: z.string().nullable(), kind: z.enum(KINDS).nullable(), evidence: z.array(z.string()),
  quantity: z.number().nullable(), unit: z.string().nullable(), usualCents: z.number().nullable(), bestCents: z.number().nullable(),
  /** It won't stay good until the next shop; `instead` is something they buy that would. */
  shortLife: z.strictObject({ keepsDays: z.number().int().min(1).max(WEEK - 1), instead: z.string().nullable() }).nullable(),
  checkFirst: z.boolean(),
  /** Buy this many instead: enough for that many weeks at the rate the house uses it. */
  buyAhead: z.strictObject({ quantity: z.number().int().positive(), weeks: z.number().int().min(2).max(MAX_AHEAD_WEEKS) }).nullable(),
  ...When,
});
export const PlanSchema = z.strictObject({
  headline: z.string(), items: z.array(ItemSchema),
  /** What the family put on the list that the shop doesn't already hold. */
  list: z.array(z.strictObject({ name: z.string(), ...When })).default([]),
  /** Another day he suggests for the shop. Only a person moves it there. */
  suggestedDay: z.strictObject({ day: z.iso.date(), why: z.string() }).nullable().default(null),
  notes: z.array(z.strictObject({ text: z.string(), evidence: z.array(z.string()) })),
  /** What the model said that broke a rule and was left out, and why. */
  leftOut: z.array(z.string()),
});
export type Plan = z.infer<typeof PlanSchema>;

export interface Planned { plan: Plan; model: string; correlationId: string; eventId: string | null }
