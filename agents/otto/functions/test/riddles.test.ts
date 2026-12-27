import { describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', async (load) => ({ ...(await load<any>()), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { logger } from 'firebase-functions/v2';
import { RIDDLES } from '../src/services/riddleBank';
import { checkGuess, matchesAnswer, normalize } from '../src/services/riddles';

describe('checkGuess', () => {
  const riddle = RIDDLES[0];
  const act = { action: 'guess' as const, riddleId: riddle.id, expectedRevision: 0, operationId: '00000000-0000-4000-8000-000000000000', guess: 'a secret guess' };
  const now = new Date('2026-11-29T15:00:00Z');

  it('logs a checker failure with the riddle and the error, never the guess, and stores the guess unchecked', async () => {
    vi.mocked(logger.warn).mockClear();
    const result = await checkGuess(riddle, act, async () => { throw new Error('404 NO_ROUTING'); }, now);
    expect(result).toEqual({ text: 'a secret guess', at: now, verdict: 'unchecked', by: 'none' });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('riddle check failed: the guess is unchecked', { riddleId: riddle.id, err: '404 NO_ROUTING' });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('a secret guess');
  });

  it('logs nothing when the checker answers', async () => {
    vi.mocked(logger.warn).mockClear();
    const result = await checkGuess(riddle, act, async () => ({ verdict: 'wrong', reason: 'no' }), now);
    expect(result).toMatchObject({ verdict: 'wrong', by: 'lens' });
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('the bank', () => {
  it('has unique ids, two hints each, and accepted answers that match themselves', () => {
    expect(new Set(RIDDLES.map((r) => r.id)).size).toBe(RIDDLES.length);
    for (const r of RIDDLES) {
      expect(r.hints).toHaveLength(2);
      expect(r.answers.length).toBeGreaterThan(0);
      for (const a of r.answers) expect(matchesAnswer(a, r.answers), `${r.id}: ${a}`).toBe(true);
    }
  });

  it('no riddle accepts the answer of a different riddle by accident', () => {
    // A cheap check against answers that are too loose ("3" accepting "36").
    expect(matchesAnswer('36', ['3', 'three'])).toBe(false);
    expect(matchesAnswer('312211', ['12'])).toBe(false);
  });
});

describe('matchesAnswer', () => {
  const hammock = ['hammock', 'a hammock'];
  it.each([
    ['Hammock', true],
    ["it's a hammock!", true],
    ['hamock', true], // one-letter slip on a long word
    ['I think its a hammock', true],
    ['net', false],
    ['bed hammock net chair rope swing tree', false], // a list → the checker decides
  ])('%s → %s', (guess, want) => {
    expect(matchesAnswer(guess as string, hammock)).toBe(want);
  });

  it('reads number words and ignores units it is told about', () => {
    expect(matchesAnswer('nine', ['9', 'day 9'])).toBe(true);
    expect(matchesAnswer('day nine', ['9', 'day 9'])).toBe(true);
    expect(matchesAnswer('7.5 degrees', ['7.5', '7.5 degrees'])).toBe(true);
    expect(matchesAnswer('8', ['9'])).toBe(false); // no spelling slack on numbers
  });

  it('a lone "I" can be the answer', () => {
    expect(matchesAnswer('I', ['i', 'the letter i'])).toBe(true);
    expect(normalize("It’s N!")).toBe('its n');
    expect(matchesAnswer("It’s N!", ['n'])).toBe(true);
  });
});
