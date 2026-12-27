import { describe, it, expect } from 'vitest';
import { withinRateLimit } from '../src/lib/ratelimit';

const NOW = 1_000_000;

describe('withinRateLimit (max 3 / 60s)', () => {
  it('allows sends under the burst', () => {
    expect(withinRateLimit([], NOW)).toBe(true);
    expect(withinRateLimit([NOW - 1000, NOW - 2000], NOW)).toBe(true);
  });
  it('blocks the 4th send inside the window', () => {
    expect(withinRateLimit([NOW - 1000, NOW - 2000, NOW - 3000], NOW)).toBe(false);
  });
  it('ignores sends older than the window', () => {
    expect(withinRateLimit([NOW - 61_000, NOW - 62_000, NOW - 63_000], NOW)).toBe(true);
  });
});
