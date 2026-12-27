import type { Claim, TruthRound } from '../data/twoTruths';

/**
 * Two Truths and a Lie — the game's rules, pure. A session is 5 unseen rounds (the bank
 * starts over once all have been seen). Each round's claims are shuffled so the lie moves around.
 * Progress (which rounds were seen, how many lies were caught) is kept on the kiosk, like the
 * circuit lab's board; catching LIE_DETECTOR_GOAL lies earns the Lie Detector badge (server catalog).
 */
export const ROUNDS_PER_SESSION = 5;
export const LIE_DETECTOR_GOAL = 25;

export interface TruthProgress {
  seen: string[];
  caught: number;
  played: number;
}
export const EMPTY_PROGRESS: TruthProgress = { seen: [], caught: 0, played: 0 };

export function shuffle<T>(xs: readonly T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** The next session's rounds: unseen ones first, in random order; tops up from the rest when nearly all are seen. */
export function pickSession(bank: readonly TruthRound[], seen: readonly string[], rand: () => number, n = ROUNDS_PER_SESSION): TruthRound[] {
  const seenSet = new Set(seen);
  const fresh = shuffle(bank.filter((r) => !seenSet.has(r.id)), rand);
  if (fresh.length >= n) return fresh.slice(0, n);
  const old = shuffle(bank.filter((r) => seenSet.has(r.id)), rand);
  return [...fresh, ...old].slice(0, n);
}

/** A round ready to play: its claims in a random order. */
export function dealRound(round: TruthRound, rand: () => number): { round: TruthRound; claims: Claim[] } {
  return { round, claims: shuffle(round.claims, rand) };
}

/** Record a played round. `seen` resets once every round in the bank has been seen. */
export function recordRound(p: TruthProgress, roundId: string, caught: boolean, bankSize: number): TruthProgress {
  let seen = p.seen.includes(roundId) ? p.seen : [...p.seen, roundId];
  if (seen.length >= bankSize) seen = [];
  return { seen, caught: p.caught + (caught ? 1 : 0), played: p.played + 1 };
}

export function parseProgress(raw: string | null): TruthProgress {
  try {
    const p = raw ? (JSON.parse(raw) as Partial<TruthProgress>) : null;
    if (!p) return EMPTY_PROGRESS;
    return {
      seen: Array.isArray(p.seen) ? p.seen.filter((s): s is string => typeof s === 'string') : [],
      caught: typeof p.caught === 'number' ? p.caught : 0,
      played: typeof p.played === 'number' ? p.played : 0,
    };
  } catch {
    return EMPTY_PROGRESS;
  }
}
