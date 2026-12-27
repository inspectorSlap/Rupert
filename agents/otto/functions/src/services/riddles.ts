import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { z } from 'zod';
import { COLLECTIONS } from '../lib/types';
import { ServiceError } from '../lib/errors';
import { localDateString } from '../lib/time';
import { settings } from '../profile/settings';
import { RIDDLES, type Riddle } from './riddleBank';

/**
 * The child's riddle — one at a time, posted in the morning, answered at any time (the after-
 * school nudge asks about it). A riddle stays up until it is solved, given up, or already
 * known; the next one is posted the following morning (`postNextRiddleCore`, run by the
 * daily `postRiddle`). "I already know this one" swaps it straight away. A new riddle comes the
 * morning after the last one closed.
 *
 * `riddles/current` is what the kiosk reads: the question, the hints asked for, the state and
 * the last guess's verdict. The answer is written there only once the riddle is closed. The bank
 * (riddleBank.ts) and `riddleLog` (outcomes, guesses, the checker's reasons) stay server-side.
 *
 * A guess is matched against the accepted answers here first (no model). Anything that doesn't match
 * goes to the injected checker — the lens (swarm/riddle-check.ts) — which says correct / close /
 * wrong. If the lens can't answer, the guess is "unchecked": never marked right or wrong by a guess.
 */

export const RIDDLE_TZ = settings.timezone;
/** Guesses allowed on one riddle (it bounds the lens calls a stuck kid can make). */
export const MAX_GUESSES = 30;
export const GUESS_RESERVATION_MS = 90_000;

export type GuessVerdict = 'correct' | 'close' | 'wrong' | 'unchecked';
export type RiddleStatus = 'open' | 'solved' | 'revealed';

export interface RiddleCurrentDoc {
  id: string;
  revision: number;
  text: string;
  hints: string[];
  hintsLeft: number;
  status: RiddleStatus;
  postedAt: Date;
  closedAt: Date | null;
  guesses: number;
  lastGuess: { text: string; verdict: GuessVerdict; at: Date; slot?: number } | null;
  /** Only once closed. */
  answer: string | null;
  explain: string | null;
}

export interface RiddleLogDoc {
  id: string;
  outcome: 'solved' | 'revealed' | 'known' | 'open';
  postedAt: Date;
  closedAt: Date | null;
  hintsUsed: number;
  guesses: { text: string; verdict: GuessVerdict; by: 'match' | 'lens' | 'none'; reason?: string; at: Date }[];
}

export type RiddleChecker = (riddle: Riddle, guess: string) => Promise<{ verdict: 'correct' | 'close' | 'wrong'; reason: string }>;

const actionIdentity = {
  riddleId: z.string().min(1).max(100),
  expectedRevision: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  operationId: z.uuid().transform(id => id.toLowerCase()),
};
export const RiddleActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...actionIdentity, action: z.literal('guess'), guess: z.string().trim().min(1).max(80) }),
  z.strictObject({ ...actionIdentity, action: z.literal('hint') }),
  z.strictObject({ ...actionIdentity, action: z.literal('giveUp') }),
  z.strictObject({ ...actionIdentity, action: z.literal('known') }),
]);
export type RiddleAction = z.infer<typeof RiddleActionSchema>;

/* ── matching (pure) ────────────────────────────────────────────────────────── */

const NUMBER_WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', twenty: '20',
};
const FILLER = new Set(['a', 'an', 'the', 'its', 'it', 'is', 'im', 'i', 'think', 'maybe', 'answer', 'you', 'are', 'my']);

/** Lower-case, letters/digits/dots only, single spaces. "It's a Hammock!" → "its a hammock". */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9.]+/g, ' ')
    .replace(/\.(?!\d)/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Words with fillers dropped and small number words as digits. A lone "i" is kept (it can be the answer). */
function words(s: string): string[] {
  const all = normalize(s).split(' ').filter(Boolean);
  const kept = all.filter((w) => !FILLER.has(w));
  return (kept.length ? kept : all).map((w) => NUMBER_WORDS[w] ?? w);
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/**
 * Does the guess match an accepted answer without a model? Exact after normalising; a one-letter
 * slip on a word of 5+ letters ("hamock"); or the answer said inside a short sentence ("its a
 * hammock i think"). A long list of guesses never matches here — that goes to the checker.
 */
export function matchesAnswer(guess: string, answers: string[]): boolean {
  const g = words(guess);
  if (!g.length) return false;
  const gs = g.join(' ');
  for (const ans of answers) {
    const a = words(ans);
    const as = a.join(' ');
    if (!as) continue;
    if (gs === as) return true;
    if (as.length >= 5 && !/\d/.test(as) && editDistance(gs, as) <= (as.length >= 8 ? 2 : 1)) return true;
    if (g.length <= a.length + 3) {
      for (let i = 0; i + a.length <= g.length; i++) {
        if (g.slice(i, i + a.length).join(' ') === as) return true;
      }
    }
  }
  return false;
}

/* ── state ──────────────────────────────────────────────────────────────────── */

const currentRef = (db: Firestore) => db.collection(COLLECTIONS.riddles).doc('current');
const logRef = (db: Firestore, id: string) => db.collection(COLLECTIONS.riddleLog).doc(id);
const asDate = (v: unknown): Date | null =>
  v instanceof Date ? v : v && typeof (v as { toDate?: () => Date }).toDate === 'function' ? (v as { toDate: () => Date }).toDate() : null;

function riddleById(id: string): Riddle {
  const r = RIDDLES.find((x) => x.id === id);
  if (!r) throw new ServiceError('failed-precondition', `Riddle ${id} is no longer in the bank.`);
  return r;
}

type ActionStatus = 'settled' | 'pending' | 'superseded';
interface ActionResult {
  current: RiddleCurrentDoc;
  verdict?: GuessVerdict;
  status: ActionStatus;
  settledRevision?: number;
}
interface Operation {
  act: RiddleAction;
  status: ActionStatus;
  deadline: number | null;
  slot?: number;
  verdict?: GuessVerdict;
  settledRevision?: number;
}
type GuessAction = Extract<RiddleAction, { action: 'guess' }>;
type GuessResult = RiddleLogDoc['guesses'][number];
const operationRef = (db: Firestore, id: string) => db.collection(COLLECTIONS.riddleOperations).doc(id);

async function readCurrent(tx: Transaction, db: Firestore): Promise<RiddleCurrentDoc | null> {
  const row = (await tx.get(currentRef(db))).data() as RiddleCurrentDoc | undefined;
  return row ? { ...row, revision: row.revision ?? 0 } : null;
}

async function readLog(tx: Transaction, db: Firestore, cur: RiddleCurrentDoc): Promise<RiddleLogDoc> {
  return (await tx.get(logRef(db, cur.id))).data() as RiddleLogDoc | undefined
    ?? { id: cur.id, outcome: 'open', postedAt: cur.postedAt, closedAt: null, hintsUsed: cur.hints.length, guesses: [] };
}

async function nextRiddle(tx: Transaction, db: Firestore, skipId?: string): Promise<Riddle | undefined> {
  const seen = new Set((await tx.get(db.collection(COLLECTIONS.riddleLog))).docs.map(d => d.id));
  return RIDDLES.find(r => !seen.has(r.id) && r.id !== skipId);
}

function post(tx: Transaction, db: Firestore, riddle: Riddle, now: Date): RiddleCurrentDoc {
  const doc: RiddleCurrentDoc = {
    id: riddle.id, revision: 0, text: riddle.text, hints: [], hintsLeft: riddle.hints.length,
    status: 'open', postedAt: now, closedAt: null, guesses: 0, lastGuess: null, answer: null, explain: null,
  };
  const log: RiddleLogDoc = { id: riddle.id, outcome: 'open', postedAt: now, closedAt: null, hintsUsed: 0, guesses: [] };
  tx.set(currentRef(db), doc);
  tx.create(logRef(db, riddle.id), log);
  return doc;
}

export async function postNextRiddleCore(db: Firestore, now: Date): Promise<{ posted: string | null; reason: string }> {
  return db.runTransaction(async tx => {
    const cur = await readCurrent(tx, db);
    if (cur?.status === 'open') return { posted: null, reason: 'open' };
    const closed = asDate(cur?.closedAt);
    if (closed && localDateString(closed, RIDDLE_TZ) === localDateString(now, RIDDLE_TZ)) {
      return { posted: null, reason: 'closed-today' };
    }
    const next = await nextRiddle(tx, db);
    if (!next) return { posted: null, reason: 'bank-empty' };
    post(tx, db, next, now);
    return { posted: next.id, reason: 'posted' };
  });
}

function close(cur: RiddleCurrentDoc, riddle: Riddle, status: 'solved' | 'revealed', now: Date): RiddleCurrentDoc {
  return { ...cur, status, closedAt: now, answer: riddle.answers[0], explain: riddle.explain };
}

function receipt(op: Operation, cur: RiddleCurrentDoc): ActionResult {
  if (op.status === 'pending' || op.status === 'superseded') return { current: cur, status: op.status };
  return {
    current: cur, status: op.status,
    ...(op.verdict ? { verdict: op.verdict } : {}),
    ...(op.settledRevision !== undefined ? { settledRevision: op.settledRevision } : {}),
  };
}

function sameRequest(a: RiddleAction, b: RiddleAction): boolean {
  return a.riddleId === b.riddleId && a.expectedRevision === b.expectedRevision && a.action === b.action &&
    (a.action !== 'guess' || (b.action === 'guess' && a.guess === b.guess));
}

async function settleGuess(
  tx: Transaction, db: Firestore, cur: RiddleCurrentDoc, op: Operation, now: Date, result?: GuessResult,
): Promise<ActionResult> {
  if (op.act.action !== 'guess' || op.slot === undefined) throw new Error('Missing guess reservation');
  const act = op.act;
  const ownsCurrent = cur.id === act.riddleId && cur.status === 'open';
  const ref = logRef(db, act.riddleId);
  const log = (await tx.get(ref)).data() as RiddleLogDoc | undefined;
  if (!log) throw new Error('Missing riddle log for reserved guess');
  const guess: GuessResult = result && now.getTime() < (op.deadline ?? 0)
    ? result
    : { text: act.guess, verdict: 'unchecked', by: 'none', at: now };
  let next = cur;
  if (ownsCurrent) {
    next = { ...cur, revision: cur.revision + 1 };
    if (guess.verdict === 'correct' || op.slot >= (cur.lastGuess?.slot ?? 0)) {
      next.lastGuess = { text: act.guess, verdict: guess.verdict, at: guess.at, slot: op.slot };
    }
    if (guess.verdict === 'correct') next = close(next, riddleById(cur.id), 'solved', now);
    tx.set(currentRef(db), next);
  }
  tx.set(ref, {
    ...log, guesses: [...log.guesses, guess],
    ...(ownsCurrent && guess.verdict === 'correct' ? { outcome: 'solved', closedAt: now } : {}),
  });
  const settled: Operation = {
    ...op, status: ownsCurrent ? 'settled' : 'superseded', deadline: null, verdict: guess.verdict,
    ...(ownsCurrent && next.lastGuess?.slot === op.slot ? { settledRevision: next.revision } : {}),
  };
  tx.set(operationRef(db, act.operationId), settled);
  return receipt(settled, next);
}

export async function checkGuess(riddle: Riddle, act: GuessAction, check: RiddleChecker, now: Date): Promise<GuessResult> {
  const base = { text: act.guess, at: now };
  if (matchesAnswer(act.guess, riddle.answers)) return { ...base, verdict: 'correct', by: 'match' };
  try {
    const result = await check(riddle, act.guess);
    return { ...base, ...result, by: 'lens' };
  } catch (err) {
    // Logged, never silent: a checker down for days once left nothing but 'unchecked' rows. The guess stays
    // in riddleLog, not in the log line.
    logger.warn('riddle check failed: the guess is unchecked', { riddleId: riddle.id, err: (err as Error)?.message ?? String(err) });
    return { ...base, verdict: 'unchecked', by: 'none' };
  }
}

/** Read, reserve or apply atomically. A committed guess reservation has exactly one checker owner. */
export async function riddleActionCore(
  db: Firestore, input: unknown, now: Date, check: RiddleChecker, clock?: () => Date,
): Promise<ActionResult> {
  const act = RiddleActionSchema.parse(input);
  const started = performance.now();
  const currentTime = clock ?? (() => new Date(now.getTime() + performance.now() - started));
  const ref = operationRef(db, act.operationId);
  const admission = await db.runTransaction(async tx => {
    const prior = (await tx.get(ref)).data() as Operation | undefined;
    const cur = await readCurrent(tx, db);
    if (!cur) throw new ServiceError('failed-precondition', 'No riddle is open right now.');
    if (prior) {
      if (!sameRequest(act, prior.act)) throw new ServiceError('already-exists', 'That action ID was already used.');
      if (prior.status === 'pending' && (prior.deadline ?? 0) <= currentTime().getTime()) {
        return { result: await settleGuess(tx, db, cur, prior, currentTime()) };
      }
      return { result: receipt(prior, cur) };
    }
    if (cur.status !== 'open' || act.riddleId !== cur.id || act.expectedRevision !== cur.revision) {
      throw new ServiceError('failed-precondition', 'The riddle changed. Refresh it before trying again.');
    }
    const riddle = riddleById(cur.id);
    const log = await readLog(tx, db, cur);
    const lref = logRef(db, cur.id);
    if (act.action === 'guess') {
      if (cur.guesses >= MAX_GUESSES) throw new ServiceError('resource-exhausted', 'That’s a lot of guesses — try a hint!');
      const slot = cur.guesses + 1;
      tx.set(currentRef(db), { ...cur, guesses: slot, revision: cur.revision + 1 });
      tx.set(lref, log);
      const op: Operation = { act, status: 'pending', slot, deadline: currentTime().getTime() + GUESS_RESERVATION_MS };
      tx.create(ref, op);
      return { riddle, op };
    }
    let next = { ...cur, revision: cur.revision + 1 };
    if (act.action === 'hint') {
      if (cur.hintsLeft <= 0) throw new ServiceError('failed-precondition', 'No hints are left.');
      const hints = riddle.hints.slice(0, cur.hints.length + 1);
      next = { ...next, hints, hintsLeft: riddle.hints.length - hints.length };
      tx.set(lref, { ...log, hintsUsed: hints.length });
      tx.set(currentRef(db), next);
    } else {
      const fresh = act.action === 'known' ? await nextRiddle(tx, db, cur.id) : undefined;
      tx.set(lref, { ...log, outcome: act.action === 'known' ? 'known' : 'revealed', closedAt: now });
      if (fresh) {
        next = post(tx, db, fresh, now);
      } else {
        next = close(next, riddle, 'revealed', now);
        tx.set(currentRef(db), next);
      }
    }
    tx.create(ref, { act, status: 'settled', deadline: null } satisfies Operation);
    return { result: { current: next, status: 'settled' } satisfies ActionResult };
  });
  if (admission.result) return admission.result;
  if (act.action !== 'guess') throw new Error('Only guesses can reserve a checker');
  const result = currentTime().getTime() < (admission.op.deadline ?? 0)
    ? await checkGuess(admission.riddle, act, check, now)
    : undefined;
  return db.runTransaction(async tx => {
    const op = (await tx.get(ref)).data() as Operation | undefined;
    const cur = await readCurrent(tx, db);
    if (!op || !cur) throw new Error('Riddle reservation disappeared');
    if (op.status !== 'pending') return receipt(op, cur);
    return settleGuess(tx, db, cur, op, currentTime(), result);
  });
}

/** Expired reservations consume their slot and settle unchecked, without repeating the checker. */
export async function sweepRiddleOperations(db: Firestore, now: Date): Promise<number> {
  const expired = await db.collection(COLLECTIONS.riddleOperations)
    .where('deadline', '>', 0).where('deadline', '<=', now.getTime()).limit(MAX_GUESSES).get();
  let recovered = 0;
  for (const candidate of expired.docs) {
    const changed = await db.runTransaction(async tx => {
      const op = (await tx.get(candidate.ref)).data() as Operation | undefined;
      if (!op || op.status !== 'pending' || (op.deadline ?? 0) > now.getTime()) return false;
      const cur = await readCurrent(tx, db);
      if (!cur) return false;
      await settleGuess(tx, db, cur, op, now);
      return true;
    });
    if (changed) recovered++;
  }
  return recovered;
}
