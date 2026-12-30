// The recipes the household keeps, as the house sends them (surfaces/protocol/house-recipes-v1.md). The house's own copy is the
// one people change; Home's follows it. The bounds are the recipe service's (surfaces/recipes/extract.py, store.py).
import { z } from 'zod';

export const MAX_RECIPES_BYTES = 1_000_000;
const MAX_KEPT = 2000, MAX_WANT = 50;
const Id = z.string().regex(/^r[0-9a-f]{16}$/), Rev = z.number().int().min(1);

export const RecipeSchema = z.strictObject({
  id: Id, rev: Rev, name: z.string().min(1).max(120), serves: z.string().max(40), time: z.string().max(40),
  ingredients: z.array(z.string().max(240)).max(100), steps: z.array(z.string().max(1200)).max(80),
  /** The page it came from, or empty. */
  url: z.string().max(2100), added: z.iso.datetime(),
});
export type Recipe = z.infer<typeof RecipeSchema>;

/** Every recipe the house has now, and the whole of those Home asked for last time. */
export const RecipesLetterSchema = z.strictObject({
  version: z.literal(1), kept: z.array(z.strictObject({ id: Id, rev: Rev })).max(MAX_KEPT), recipes: z.array(RecipeSchema).max(MAX_WANT),
});
export type RecipesLetter = z.infer<typeof RecipesLetterSchema>;
export const wantedNow = (ids: string[]): string[] => ids.slice(0, MAX_WANT);
