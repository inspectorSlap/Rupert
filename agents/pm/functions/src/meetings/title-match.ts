// Matching the words the operator used to a recording's title.
//
// Wispr's search matches letters literally, over summaries as well as titles. So "Tideline" finds every
// meeting that mentions Tideline and misses the ones titled "T1deline". PM compares titles itself.

const JOINING = ['a', 'an', 'and', 'the', 'of', 'for', 'from', 'in', 'on', 'to', 'with', 'my', 'our'];
/** Words that say "a meeting" and not which one. */
const GENERIC = new Set([...JOINING, 'call', 'meeting', 'recording', 'transcript']);
const EXACT = 10;
const CLOSE = 9;                             // a typo still matches, just behind the same word spelled right

const rawWords = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/(?<=[\p{L}\p{N}])[.'’](?=[\p{L}\p{N}])/gu, '')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Lower-case words, with digits standing in for letters read as letters: "T1.deline" → "tideline", "Group 3" keeps its 3. */
export function titleWords(text: string): string[] {
  return rawWords(text)
    .map(w => (/\p{L}/u.test(w) ? w.replace(/1/g, 'i').replace(/0/g, 'o') : w));
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

function wordScore(asked: string, inTitle: string): number {
  if (asked === inTitle) return EXACT;
  const shorter = Math.min(asked.length, inTitle.length);
  // Short words and numbers have too many near neighbours ("group 2" is not "group 3").
  if (shorter < 5) return 0;
  if (asked.startsWith(inTitle) || inTitle.startsWith(asked)) return CLOSE;   // calendar / calendaring
  return editDistance(asked, inTitle) <= (shorter >= 9 ? 2 : 1) ? CLOSE : 0;
}

// 2026-12-17, 12/17, 3:30, 3pm. The rest of the dates are told by the words around them.
const DATE_OR_TIME = /(?<!\d)(?:\d{4}-\d{1,2}(?:-\d{1,2})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|(?:\d{1,2}:)?\d{1,2}\s*[ap]\.?m\b|\d{1,2}:\d{2})(?!\d)/gi;
const MONTH = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;

/** The numbers in a text: those a word names ("Group 3", "3rd group", "Q3", "Dec 17"), and all that are no date or time. */
function numbersIn(text: string) {
  const words = rawWords(text.replace(DATE_OR_TIME, ' '));
  const named = new Map<string, Set<number>>(), plain = new Set<number>();
  words.forEach((word, i) => {
    const [, prefix, digits, ordinal] = /^(\p{L}*)(\d+)(st|nd|rd|th)?$/u.exec(word) ?? [];
    if (!digits) return;
    const before = prefix || words[i - 1], after = words[i + 1];
    const year = /^(?:19|20)\d\d$/.test(digits), ofMonth = MONTH.test(before ?? '');
    const name = ordinal && !ofMonth ? after : before;
    const isName = !!name && /^\p{L}+$/u.test(name) && !JOINING.includes(name) && name !== 'at';
    // "Budget 2027" is held against "Budget 2026", never against "Budget 2".
    const key = year ? `${name} (year)` : name;
    if (isName) named.set(key, (named.get(key) ?? new Set()).add(Number(digits)));
    const date = year || ofMonth || MONTH.test(after ?? '') || before === 'at' || (ordinal && !isName);
    if (!date) plain.add(Number(digits));
  });
  return { named, plain };
}

/** The title carries another number than the one asked for: "Group 2" for "Group 3". No number on either side is no conflict. */
export function numbersConflict(asked: string, title: string): boolean {
  const a = numbersIn(asked), t = numbersIn(title);
  const differ = (x: Set<number>, y: Set<number> | undefined) => !!x.size && !!y?.size && ![...x].some(n => y.has(n));
  return differ(a.plain, t.plain) || [...a.named].some(([name, numbers]) => differ(numbers, t.named.get(name)));
}

/** Each word alone and joined to the next, so "PaperKite" and "Paper Kite" are the same name. */
const withJoins = (words: string[]) => [...words, ...words.slice(1).map((w, i) => words[i] + w)];

export interface TitleScore {
  score: number;
  /** More than half of what was said is in the title, and no number in it is another than the one asked for. */
  strong: boolean;
}

/** How much of what was said is in the title. A title that is exactly those words outranks a longer one holding them. */
export function scoreTitle(asked: string, title: string): TitleScore {
  const all = titleWords(asked);
  const specific = all.filter(w => !GENERIC.has(w));
  const words = specific.length ? specific : all;
  const inTitle = titleWords(title);
  if (!words.length || !inTitle.length) return { score: 0, strong: false };

  const targets = withJoins(inTitle);
  const scores = words.map(word => Math.max(...targets.map(t => wordScore(word, t))));
  words.slice(1).forEach((word, i) => {
    if (!inTitle.includes(words[i] + word)) return;
    scores[i] = EXACT;
    scores[i + 1] = EXACT;
  });
  const half = (words.length * EXACT) / 2;
  const sum = scores.reduce((a, b) => a + b, 0);
  // Held to half, a title with the wrong number ranks behind every strong one.
  if (numbersConflict(asked, title)) return { score: Math.min(sum, half), strong: false };
  return { score: sum + (all.join('') === inTitle.join('') ? 1 : 0), strong: sum > half };
}
