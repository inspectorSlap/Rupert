import type { Nudge } from '../types';
import { dateKey } from './phases';

/**
 * The kiosk's view of the riddle (`riddles/current`) and the fixed lines Otto says about it.
 * Every word the child reads here is written in this file: the model only returns a verdict
 * (correct / close / wrong), never text to show.
 */
export type GuessVerdict = 'correct' | 'close' | 'wrong' | 'unchecked';

export interface RiddleView {
  id: string;
  revision: number;
  text: string;
  hints: string[];
  hintsLeft: number;
  status: 'open' | 'solved' | 'revealed';
  postedAt: Date | null;
  closedAt: Date | null;
  guesses: number;
  lastGuess: { text: string; verdict: GuessVerdict } | null;
  answer: string | null;
  explain: string | null;
}

const toDate = (v: unknown): Date | null => {
  if (v && typeof (v as { toDate?: () => Date }).toDate === 'function') return (v as { toDate: () => Date }).toDate();
  if (typeof v === 'string' || v instanceof Date) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};

const VERDICTS: GuessVerdict[] = ['correct', 'close', 'wrong', 'unchecked'];

export function parseRiddle(d: Record<string, unknown> | undefined): RiddleView | null {
  if (!d || typeof d.text !== 'string' || typeof d.id !== 'string') return null;
  const status = d.status === 'solved' || d.status === 'revealed' ? d.status : 'open';
  const lg = d.lastGuess as { text?: unknown; verdict?: unknown } | null | undefined;
  return {
    id: d.id,
    revision: typeof d.revision === 'number' && Number.isSafeInteger(d.revision) && d.revision >= 0 ? d.revision : 0,
    text: d.text,
    hints: Array.isArray(d.hints) ? d.hints.filter((h): h is string => typeof h === 'string') : [],
    hintsLeft: typeof d.hintsLeft === 'number' ? d.hintsLeft : 0,
    status,
    postedAt: toDate(d.postedAt),
    closedAt: toDate(d.closedAt),
    guesses: typeof d.guesses === 'number' ? d.guesses : 0,
    lastGuess:
      lg && typeof lg.text === 'string' && VERDICTS.includes(lg.verdict as GuessVerdict)
        ? { text: lg.text, verdict: lg.verdict as GuessVerdict }
        : null,
    answer: status !== 'open' && typeof d.answer === 'string' ? d.answer : null,
    explain: status !== 'open' && typeof d.explain === 'string' ? d.explain : null,
  };
}

const CLOSE = ['Ooh — close! You’re circling it.', 'Warm… very warm. Keep going.', 'So close. Tweak it a little.'];
const WRONG = ['Not it — but good thinking. Try again!', 'Nope! Read it once more, slowly.', 'Not that one. Want a hint?'];

/** What Otto says back to a guess. `n` (the guess count) rotates the line so it doesn't repeat. */
export function replyFor(verdict: GuessVerdict, n: number): string {
  if (verdict === 'correct') return 'YES! You cracked it. 🧠';
  if (verdict === 'close') return CLOSE[n % CLOSE.length];
  if (verdict === 'wrong') return WRONG[n % WRONG.length];
  return 'Hmm, I couldn’t check that one. Try saying it another way.';
}

/** The riddle chip's tag on Home: in the morning it's a teaser for later. */
export function chipLabel(r: RiddleView, now: Date): string {
  return now.getHours() < 12 && r.postedAt && dateKey(r.postedAt) === dateKey(now) ? 'MORNING RIDDLE' : 'RIDDLE';
}

/**
 * The free-time question on Home's guidance tile, while a riddle is open: "did you crack it?".
 * A parent's message for today still wins (the caller checks); this beats Otto's evergreen nudges.
 */
export function riddleNudge(r: RiddleView | null, now: Date): Nudge | null {
  if (!r || r.status !== 'open') return null;
  const today = r.postedAt != null && dateKey(r.postedAt) === dateKey(now);
  return {
    id: `riddle-${r.id}`,
    context: 'free',
    from: 'otto',
    text: today ? 'Did you crack this morning’s riddle?' : 'Still chewing on that riddle? Got an answer yet?',
    cta: 'Answer it ▶',
  };
}
