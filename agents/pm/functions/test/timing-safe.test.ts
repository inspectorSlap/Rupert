import { describe, it, expect } from 'vitest';
import { timingSafeEqualStr } from '../src/platform/timing-safe';

describe('timingSafeEqualStr', () => {
  it('equal strings → true', () => {
    expect(timingSafeEqualStr('super-secret-value', 'super-secret-value')).toBe(true);
  });

  it('different strings of the same length → false', () => {
    expect(timingSafeEqualStr('secret-aaaaaa', 'secret-bbbbbb')).toBe(false);
  });

  it('different lengths → false (never throws — timingSafeEqual needs equal lengths)', () => {
    expect(timingSafeEqualStr('short', 'a-much-longer-secret')).toBe(false);
    expect(timingSafeEqualStr('a-much-longer-secret', 'short')).toBe(false);
  });

  it('either side empty → false (an unset secret must never authorize)', () => {
    expect(timingSafeEqualStr('', 'x')).toBe(false);
    expect(timingSafeEqualStr('x', '')).toBe(false);
    expect(timingSafeEqualStr('', '')).toBe(false);
  });

  it('a one-character prefix match is still false (no short-circuit acceptance)', () => {
    expect(timingSafeEqualStr('password', 'p')).toBe(false);
    expect(timingSafeEqualStr('p', 'password')).toBe(false);
  });

  it('multibyte-safe (compares bytes, not code units)', () => {
    expect(timingSafeEqualStr('café-secret', 'café-secret')).toBe(true);
    expect(timingSafeEqualStr('café-secret', 'cafe-secret')).toBe(false);
  });
});
