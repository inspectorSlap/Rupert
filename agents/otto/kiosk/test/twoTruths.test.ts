import { describe, expect, it } from 'vitest';
import { TWO_TRUTHS } from '../src/data/twoTruths';
import { EMPTY_PROGRESS, dealRound, parseProgress, pickSession, recordRound } from '../src/lib/twoTruths';

/** A seeded generator, so shuffles are repeatable. */
function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
}

describe('the Two Truths bank', () => {
  it('has unique ids and exactly one lie (and two truths) in every round', () => {
    expect(new Set(TWO_TRUTHS.map((r) => r.id)).size).toBe(TWO_TRUTHS.length);
    for (const r of TWO_TRUTHS) {
      expect(r.claims.filter((c) => !c.truth), r.id).toHaveLength(1);
      for (const c of r.claims) {
        expect(c.text.length, r.id).toBeGreaterThan(10);
        expect(c.why.length, r.id).toBeGreaterThan(10);
      }
    }
  });

  it('has at least 50 rounds', () => {
    expect(TWO_TRUTHS.length).toBeGreaterThanOrEqual(50);
  });
});

describe('sessions', () => {
  it('deals 5 unseen rounds', () => {
    const seen = TWO_TRUTHS.slice(0, 40).map((r) => r.id);
    const s = pickSession(TWO_TRUTHS, seen, seeded(1));
    expect(s).toHaveLength(5);
    for (const r of s) expect(seen).not.toContain(r.id);
  });

  it('tops up from seen rounds when fewer than 5 are fresh, without repeats', () => {
    const seen = TWO_TRUTHS.slice(2).map((r) => r.id);
    const s = pickSession(TWO_TRUTHS, seen, seeded(2));
    expect(s).toHaveLength(5);
    expect(new Set(s.map((r) => r.id)).size).toBe(5);
    expect(s.slice(0, 2).map((r) => r.id).sort()).toEqual(TWO_TRUTHS.slice(0, 2).map((r) => r.id).sort());
  });

  it('shuffles the claims so the lie moves around', () => {
    const positions = new Set<number>();
    for (let k = 0; k < 60; k++) positions.add(dealRound(TWO_TRUTHS[0], Math.random).claims.findIndex((c) => !c.truth));
    expect(positions.size).toBe(3);
  });

  it('counts caught lies, and starts the bank over once everything is seen', () => {
    let p = recordRound(EMPTY_PROGRESS, 'a01', true, 3);
    p = recordRound(p, 'a02', false, 3);
    expect(p).toEqual({ seen: ['a01', 'a02'], caught: 1, played: 2 });
    p = recordRound(p, 'a03', true, 3);
    expect(p).toEqual({ seen: [], caught: 2, played: 3 });
  });

  it('reads saved progress defensively', () => {
    expect(parseProgress(null)).toEqual(EMPTY_PROGRESS);
    expect(parseProgress('not json')).toEqual(EMPTY_PROGRESS);
    expect(parseProgress('{"seen":["a01",4],"caught":7}')).toEqual({ seen: ['a01'], caught: 7, played: 0 });
  });
});
