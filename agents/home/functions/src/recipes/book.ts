// Home's copy of the house's recipes. The house says what it has and Home asks for what it lacks, so a letter that was lost is
// made good by the next. A recipe taken away in the house is marked, never deleted: one that is put back needs no sending.
import type { Firestore } from 'firebase-admin/firestore';
import { wantedNow, type Recipe, type RecipesLetter } from '../contracts/house-recipes-v1';
import { COL } from '../firestore/collections';

type Kept = Recipe & { removed: boolean };
const BATCH = 400;

/** Takes one letter and answers with the ids whose whole recipe to send next. */
export async function takeRecipes(db: Firestore, letter: RecipesLetter, nowMs: number): Promise<string[]> {
  const col = db.collection(COL.recipes), now = new Map(letter.kept.map((k) => [k.id, k.rev]));
  const have = new Map((await col.select('rev', 'removed').get()).docs.map((d) => [d.id, d.data() as Pick<Kept, 'rev' | 'removed'>]));
  const writes: [string, Partial<Kept>][] = [];
  for (const r of letter.recipes) if (now.get(r.id) === r.rev) { writes.push([r.id, { ...r, removed: false }]); have.set(r.id, { rev: r.rev, removed: false }); }
  for (const [id, { removed }] of have) if (removed === now.has(id)) writes.push([id, { removed: !removed }]);
  for (let i = 0; i < writes.length; i += BATCH) {
    const batch = db.batch();
    for (const [id, what] of writes.slice(i, i + BATCH)) batch.set(col.doc(id), what, { merge: true });
    await batch.commit();
  }
  await db.collection(COL.emitterState).doc('recipes').set({ sentAt: new Date(nowMs).toISOString() });
  return wantedNow(letter.kept.filter((k) => have.get(k.id)?.rev !== k.rev).map((k) => k.id));
}

/** The recipes the house has, newest first, and when it last sent word (null when it never has). */
export async function readRecipes(db: Firestore): Promise<{ sentAt: string | null; recipes: Recipe[] }> {
  const [state, all] = await Promise.all([db.collection(COL.emitterState).doc('recipes').get(), db.collection(COL.recipes).where('removed', '==', false).get()]);
  return { sentAt: (state.get('sentAt') as string | undefined) ?? null, recipes: all.docs.map((d) => d.data() as Recipe).sort((a, b) => b.added.localeCompare(a.added)) };
}
