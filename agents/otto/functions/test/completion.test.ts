import { describe, it, expect } from 'vitest';
import {
  isRunComplete,
  isValidItem,
  withCompletedItem,
  isOnTime,
} from '../src/lib/completion';

const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

describe('isRunComplete', () => {
  it('is true only when every item is present', () => {
    expect(isRunComplete(items, ['a', 'b'])).toBe(false);
    expect(isRunComplete(items, ['a', 'b', 'c'])).toBe(true);
    expect(isRunComplete(items, ['c', 'b', 'a', 'a'])).toBe(true); // order/dupes irrelevant
  });
  it('an empty checklist is never complete', () => {
    expect(isRunComplete([], [])).toBe(false);
  });
});

describe('isValidItem', () => {
  it('guards against items not on the checklist', () => {
    expect(isValidItem(items, 'b')).toBe(true);
    expect(isValidItem(items, 'z')).toBe(false);
  });
});

describe('withCompletedItem — idempotent append', () => {
  it('adds a new item', () => {
    expect(withCompletedItem(['a'], 'b')).toEqual(['a', 'b']);
  });
  it('is a no-op for an already-present item (and returns the same array ref)', () => {
    const arr = ['a', 'b'];
    expect(withCompletedItem(arr, 'a')).toBe(arr);
  });
});

describe('isOnTime — same local day', () => {
  const tz = 'America/New_York';
  it('true when completed on the activation date (late evening, still same EST day)', () => {
    // 2026-01-15T23:30 EST = 2026-01-16T04:30Z, but localDate is still 2026-01-15.
    expect(isOnTime(new Date('2026-01-16T04:30:00Z'), '2026-01-15', tz)).toBe(true);
  });
  it('false when completed the next local day', () => {
    // 2026-01-16T06:00 EST = 2026-01-16T11:00Z → localDate 2026-01-16.
    expect(isOnTime(new Date('2026-01-16T11:00:00Z'), '2026-01-15', tz)).toBe(false);
  });
});
