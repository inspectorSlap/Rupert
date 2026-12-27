import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { ZodError } from 'zod';
import { REGION, SECRETS, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { riddleActionCore, type RiddleCurrentDoc } from '../services/riddles';
import { checkRiddleAnswer } from '../swarm/riddle-check';

/**
 * The child's riddle, from the kiosk: guess, hint, give up, or "I already know this one"
 * (services/riddles.ts). A guess that doesn't match an accepted answer is judged by a model
 * (swarm/riddle-check.ts), so this function holds Otto's model credential. Device is read-only on
 * `riddles` in rules; this is the write path.
 */
export const riddleAction = onCall({ region: REGION, secrets: [SECRETS.lens], timeoutSeconds: 60 }, async (request) => {
  await requireDevice(request.auth);
  try {
    const { current, verdict, status, settledRevision } = await riddleActionCore(getDb(), request.data, new Date(), (riddle, guess) =>
      checkRiddleAnswer(riddle, guess),
    );
    return { status, settledRevision: settledRevision ?? null, verdict: verdict ?? null, current: wire(current) };
  } catch (err) {
    if (err instanceof ZodError) throw new HttpsError('invalid-argument', 'Bad riddle action.');
    throw toHttpsError(err);
  }
});

const iso = (d: Date | null): string | null => {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString();
  return (d as { toDate: () => Date }).toDate().toISOString();
};
function wire(c: RiddleCurrentDoc) {
  return { ...c, postedAt: iso(c.postedAt), closedAt: iso(c.closedAt), lastGuess: c.lastGuess ? { ...c.lastGuess, at: iso(c.lastGuess.at) } : null };
}
