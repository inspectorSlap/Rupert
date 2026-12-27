import { describe, expect, it } from 'vitest';
import { chipLabel, parseRiddle, replyFor, riddleNudge } from '../src/lib/riddle';

const MON_7AM = new Date(2026, 10, 16, 7, 0);
const MON_4PM = new Date(2026, 10, 16, 16, 0);
const TUE_4PM = new Date(2026, 10, 17, 16, 0);
const base = { id: 'r01', text: 'I’m full of holes…', hints: [], hintsLeft: 2, status: 'open', postedAt: new Date(2026, 10, 16, 6, 0), guesses: 0, lastGuess: null };

describe('parseRiddle', () => {
  it('never exposes an answer while the riddle is open, even if one is in the doc', () => {
    const r = parseRiddle({ ...base, answer: 'hammock', explain: 'a net' })!;
    expect([r.answer, r.explain]).toEqual([null, null]);
  });

  it('shows the answer once closed', () => {
    const r = parseRiddle({ ...base, status: 'solved', answer: 'hammock', explain: 'a net' })!;
    expect(r.answer).toBe('hammock');
  });

  it('ignores a doc without text, and an unknown verdict', () => {
    expect(parseRiddle(undefined)).toBeNull();
    expect(parseRiddle({ id: 'r01' })).toBeNull();
    expect(parseRiddle({ ...base, lastGuess: { text: 'x', verdict: 'maybe' } })!.lastGuess).toBeNull();
  });
});

describe('Otto’s lines', () => {
  it('in the morning the chip is a teaser; the free-time nudge asks if it is cracked', () => {
    const r = parseRiddle(base)!;
    expect(chipLabel(r, MON_7AM)).toBe('MORNING RIDDLE');
    expect(chipLabel(r, MON_4PM)).toBe('RIDDLE');
    expect(riddleNudge(r, MON_4PM)).toMatchObject({ context: 'free', from: 'otto', text: 'Did you crack this morning’s riddle?', cta: 'Answer it ▶' });
    expect(riddleNudge(r, TUE_4PM)!.text).toMatch(/Still chewing/);
  });

  it('no nudge once the riddle is closed', () => {
    expect(riddleNudge(parseRiddle({ ...base, status: 'revealed' }), MON_4PM)).toBeNull();
    expect(riddleNudge(null, MON_4PM)).toBeNull();
  });

  it('every verdict has a fixed reply', () => {
    for (const v of ['correct', 'close', 'wrong', 'unchecked'] as const) expect(replyFor(v, 3).length).toBeGreaterThan(5);
  });
});
