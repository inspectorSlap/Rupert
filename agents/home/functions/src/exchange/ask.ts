// The questions another agent may ask of Home, and what answers each. Read only.
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { askGroceries } from '../groceries/answer';
import { answerRecipes } from '../recipes/answer';
import { readRecipes } from '../recipes/book';

export const AskSchema = z.strictObject({ ask: z.enum(['groceries', 'recipes']), find: z.string().trim().min(1).max(80).optional() });
export type Ask = z.infer<typeof AskSchema>;

export const answerAsk = async (db: Firestore, { ask, find }: Ask, nowMs: number): Promise<unknown> =>
  ask === 'recipes' ? answerRecipes(await readRecipes(db), find) : askGroceries(db, find, nowMs);
