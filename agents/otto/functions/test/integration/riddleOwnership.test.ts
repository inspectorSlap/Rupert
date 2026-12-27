import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { RIDDLES } from '../../src/services/riddleBank';
import {
  GUESS_RESERVATION_MS, MAX_GUESSES, postNextRiddleCore, riddleActionCore, sweepRiddleOperations,
  type RiddleChecker, type RiddleCurrentDoc,
} from '../../src/services/riddles';

const project = 'demo-otto';
const morning = new Date('2026-11-16T11:00:00Z');
const now = new Date('2026-11-16T21:00:00Z');
const tomorrow = new Date('2026-11-17T11:00:00Z');
const id = RIDDLES[0].id;
const wrong = { verdict: 'wrong', reason: 'fixture reason' } as const;
const correct = { verdict: 'correct', reason: 'fixture reason' } as const;
let app: App;
let db: Firestore;
const current = async () => (await db.doc('riddles/current').get()).data() as RiddleCurrentDoc;
const log = async (riddleId = id) => (await db.doc(`riddleLog/${riddleId}`).get()).data();
const identity = (expectedRevision: number) => ({ riddleId: id, expectedRevision, operationId: randomUUID() });
const inputGuess = (expectedRevision: number, guess: string) => ({ ...identity(expectedRevision), action: 'guess', guess });
const never = vi.fn<RiddleChecker>(() => Promise.reject(new Error('unexpected checker call')));
const submit = (input: unknown, check: RiddleChecker = never, at = now) => riddleActionCore(db, input, at, check, () => at);
function pauseChecker() {
  let started!: () => void;
  let release!: (result: Awaited<ReturnType<RiddleChecker>>) => void;
  const admitted = new Promise<void>(resolve => { started = resolve; });
  const ready = new Promise<Awaited<ReturnType<RiddleChecker>>>(resolve => { release = resolve; });
  const check = vi.fn<RiddleChecker>(async () => {
    started();
    return ready;
  });
  return { admitted, release, check };
}

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Local emulator required');
  app = initializeApp({ projectId: project }, 'riddle-ownership');
  db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  const cleared = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  expect(cleared.ok).toBe(true);
  never.mockClear();
});

describe('riddle ownership', () => {
  it('posts at most once under concurrent schedulers and advances after a matching answer only the following day', async () => {
    const attempts = await Promise.all([postNextRiddleCore(db, morning), postNextRiddleCore(db, morning)]);
    expect(attempts.map(result => result.reason).sort()).toEqual(['open', 'posted']);
    expect(await current()).toMatchObject({ id, revision: 0, status: 'open', hints: [], answer: null, explain: null });
    const result = await submit(inputGuess(0, 'an umbrella'));
    expect(result).toMatchObject({ verdict: 'correct', current: { status: 'solved', answer: 'umbrella', guesses: 1 } });
    expect(never).not.toHaveBeenCalled();
    expect(await log()).toMatchObject({ outcome: 'solved', guesses: [expect.objectContaining({ by: 'match', verdict: 'correct' })] });
    expect((await postNextRiddleCore(db, now)).reason).toBe('closed-today');
    expect((await postNextRiddleCore(db, tomorrow)).posted).toBe(RIDDLES[1].id);
  });

  it('deduplicates a pending guess, then retains both admitted results even when they finish out of order', async () => {
    await postNextRiddleCore(db, morning);
    const pause = pauseChecker();
    const early = inputGuess(0, 'swing');
    const attempt = submit(early, pause.check);
    await pause.admitted;
    expect(await submit(early, pause.check)).toMatchObject({ status: 'pending', current: { revision: 1, guesses: 1 } });
    const latest = inputGuess(1, 'fishing net');
    const actual = await submit(latest, async () => ({ verdict: 'close', reason: 'a net' }));
    expect(actual).toMatchObject({ verdict: 'close', settledRevision: 3 });
    pause.release(wrong);
    expect(await attempt).toMatchObject({ status: 'settled', verdict: 'wrong' });
    expect(await log()).toMatchObject({ guesses: [
      expect.objectContaining({ verdict: 'close' }),
      expect.objectContaining({ verdict: 'wrong', reason: wrong.reason }),
    ] });
    expect(await current()).toMatchObject({ revision: 4, guesses: 2, lastGuess: { text: 'fishing net', verdict: 'close' } });
    expect(JSON.stringify(await current())).not.toContain(wrong.reason);
    expect(await submit(latest)).toMatchObject({ verdict: 'close', settledRevision: 3, current: { revision: 4 } });
    expect(await submit(early)).toMatchObject({ verdict: 'wrong' });
    expect(pause.check).toHaveBeenCalledOnce();
    expect(never).not.toHaveBeenCalled();
  });

  it('enforces the cap including in-flight guesses and rejects stale new actions', async () => {
    await postNextRiddleCore(db, morning);
    await db.doc('riddles/current').update({ guesses: MAX_GUESSES - 1 });
    const pause = pauseChecker();
    const admitted = submit(inputGuess(0, 'swing'), pause.check);
    await pause.admitted;
    try {
      await expect(submit(inputGuess(0, 'fishing net'))).rejects.toMatchObject({ code: 'failed-precondition' });
      const contenders = await Promise.allSettled([submit(inputGuess(1, 'fishing net')), submit(inputGuess(1, 'tree'))]);
      expect(contenders).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
        status: 'rejected', reason: expect.objectContaining({ code: 'resource-exhausted' }),
      })));
    } finally {
      pause.release(wrong);
      await admitted;
    }
    expect(never).not.toHaveBeenCalled();
    expect(await current()).toMatchObject({ guesses: MAX_GUESSES });
  });

  it.each(['known', 'giveUp'] as const)('keeps %s authoritative when an earlier checker returns correct', async action => {
    await postNextRiddleCore(db, morning);
    const pause = pauseChecker();
    const attempt = submit(inputGuess(0, 'swing'), pause.check);
    await pause.admitted;
    const closeIntent = { ...identity(1), action };
    const closed = await submit(closeIntent);
    pause.release(correct);
    expect(await attempt).toMatchObject({ status: 'superseded' });
    expect((await current()).id).toBe(closed.current.id);
    expect((await current()).status).toBe(closed.current.status);
    expect(await log()).toMatchObject({
      outcome: action === 'known' ? 'known' : 'revealed', guesses: [expect.objectContaining({ verdict: 'correct' })],
    });
    if (action === 'known') expect(await log(RIDDLES[1].id)).toMatchObject({ outcome: 'open', guesses: [] });
    expect(await submit(closeIntent)).toMatchObject({ status: 'settled', current: { id: closed.current.id } });
  });

  it('sweeps expired guesses to unchecked and rejects a late checker result without rechecking', async () => {
    await postNextRiddleCore(db, morning);
    const pause = pauseChecker();
    const act = inputGuess(0, 'swing');
    const attempt = submit(act, pause.check);
    await pause.admitted;
    const deadline = new Date(now.getTime() + GUESS_RESERVATION_MS);
    expect(await sweepRiddleOperations(db, now)).toBe(0);
    expect(await sweepRiddleOperations(db, deadline)).toBe(1);
    pause.release(correct);
    expect(await attempt).toMatchObject({ verdict: 'unchecked', current: { status: 'open', guesses: 1 } });
    expect(await submit(act, pause.check, deadline)).toMatchObject({ verdict: 'unchecked' });
    expect(await log()).toMatchObject({ outcome: 'open', guesses: [expect.objectContaining({ verdict: 'unchecked', by: 'none' })] });
    expect(await sweepRiddleOperations(db, deadline)).toBe(0);
    expect(pause.check).toHaveBeenCalledOnce();
  });

  it('recovers an expired exact retry and prevents changed payload UUID reuse', async () => {
    await postNextRiddleCore(db, morning);
    const pause = pauseChecker();
    const act = inputGuess(0, 'swing');
    const attempt = submit(act, pause.check);
    await pause.admitted;
    const deadline = new Date(now.getTime() + GUESS_RESERVATION_MS);
    await expect(submit({ ...act, guess: 'another' }, pause.check, deadline)).rejects.toMatchObject({ code: 'already-exists' });
    expect(await submit(act, pause.check, deadline)).toMatchObject({ verdict: 'unchecked', status: 'settled' });
    pause.release(correct);
    expect(await attempt).toMatchObject({ verdict: 'unchecked' });
    expect(pause.check).toHaveBeenCalledOnce();
  });

  it('accepts a legacy revisionless view as revision zero and spends a hint only once', async () => {
    await postNextRiddleCore(db, morning);
    const { revision: _removed, ...legacy } = await current();
    await db.doc('riddles/current').set(legacy);
    const hint = { ...identity(0), action: 'hint' };
    const h = await Promise.all([submit(hint), submit(hint)]);
    expect(h[0].current).toMatchObject({ revision: 1, hints: [RIDDLES[0].hints[0]] });
    expect(h[1].current).toEqual(h[0].current);
    expect(await log()).toMatchObject({ hintsUsed: 1 });
    await submit({ ...identity(1), action: 'hint' });
    await expect(submit({ ...identity(2), action: 'hint' })).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('records checker failure as unchecked and rejects malformed actions before writes', async () => {
    await postNextRiddleCore(db, morning);
    await expect(submit({ ...identity(0), action: 'guess', guess: '' })).rejects.toThrow();
    await expect(submit({ action: 'hint' })).rejects.toThrow();
    const result = await submit(inputGuess(0, 'swing'), async () => { throw new Error('fixture checker failure'); });
    expect(result).toMatchObject({ verdict: 'unchecked', current: { status: 'open', guesses: 1 } });
  });
});
