// The household's recipes, told to another agent. Without a search, their names; with one, the closest of them whole. Pure.
import type { Recipe } from '../contracts/house-recipes-v1';
import { sharedWords, wordsOf } from '../prices/words';

const MAX_WHOLE = 3, MAX_MORE = 20;
/** The Exchange carries 64 KiB back, and one recipe is at most 56,000 bytes. */
const MOST_BYTES = 56_000;
const brief = (r: Recipe) => ({ name: r.name, ...(r.serves ? { serves: r.serves } : {}), ...(r.time ? { time: r.time } : {}) });

/** The first of these that fit, one at least. */
function fitting<T>(all: T[]): T[] {
  let bytes = 0;
  const past = all.findIndex((x, i) => { bytes += Buffer.byteLength(JSON.stringify(x), 'utf8') + 1; return i > 0 && bytes > MOST_BYTES; });
  return past < 0 ? all : all.slice(0, past);
}

export function answerRecipes({ sentAt, recipes }: { sentAt: string | null; recipes: Recipe[] }, find?: string) {
  const about = { lastHeardFromTheKitchen: sentAt, howMany: recipes.length };
  if (!find) return { ...about, recipes: fitting(recipes.map(brief)) };
  const want = new Set(wordsOf(find));
  const near = recipes.map((r) => ({ r, named: sharedWords(r.name, want), used: sharedWords(r.ingredients.join(' '), want) })).filter((x) => x.named + x.used > 0)
    .sort((a, b) => b.named - a.named || b.used - a.used).map((x) => x.r);
  const whole = fitting(near.slice(0, MAX_WHOLE).map((r) => ({ ...brief(r), ingredients: r.ingredients, steps: r.steps, ...(r.url ? { from: r.url } : {}) })));
  return { ...about, words: find, found: whole, alsoFound: near.slice(whole.length, whole.length + MAX_MORE).map(brief) };
}
