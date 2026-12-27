import { describe, it, expect } from 'vitest';
import { makeupDate } from '../src/services/makeup';

// Nov 2026: Sun 8, Mon 9, Tue 10, Wed 11, Thu 12, Fri 13, Sat 14.
describe('makeupDate', () => {
  it('returns the Saturday of the same (Sunday-start) week as a Tue/Thu class', () => {
    expect(makeupDate('2026-11-10', 6)).toBe('2026-11-14'); // Tue → Sat
    expect(makeupDate('2026-11-12', 6)).toBe('2026-11-14'); // Thu → Sat (same week)
  });
});
