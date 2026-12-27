import { describe, it, expect } from 'vitest';
import { isSessionSettled } from '../src/scripts/sleep-quality';

describe('isSessionSettled', () => {
  it('settled only when wakeConfirmedEnd matches this exact endTime', () => {
    expect(isSessionSettled('2026-09-15T05:01:00-04:00', '2026-09-15T05:01:00-04:00')).toBe(true);
  });

  it('an advanced endTime invalidates a stale confirmation (the fragment-supersession guard)', () => {
    expect(isSessionSettled('2026-09-15T06:30:00-04:00', '2026-09-15T05:01:00-04:00')).toBe(false);
  });

  it('null endTime → not settled', () => {
    expect(isSessionSettled(null, '2026-09-15T05:01:00-04:00')).toBe(false);
  });

  it('null wakeConfirmedEnd (no wake claimed yet) → not settled', () => {
    expect(isSessionSettled('2026-09-15T05:01:00-04:00', null)).toBe(false);
  });

  it('both null → not settled', () => {
    expect(isSessionSettled(null, null)).toBe(false);
  });

  it('edge: two empty strings are equal and both non-null → returns true (documented behavior)', () => {
    expect(isSessionSettled('', '')).toBe(true);
  });
});
