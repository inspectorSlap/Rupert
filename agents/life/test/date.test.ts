import './fixtures/profile';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { fmtDate, fmtNowET, fmtFullDate } from '../src/utils/date';

describe('fmtDate is the Eastern date', () => {
  const saved = process.env.TZ;
  beforeAll(() => { process.env.TZ = 'UTC'; });
  afterAll(() => { if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved; });

  it('9 pm EST is still today, though it is tomorrow in UTC', () => {
    const d = new Date('2026-11-09T02:00:00Z');
    expect(fmtDate(d)).toBe('Nov 8, 2026');
    expect(fmtNowET(d)).toContain('November 8, 2026');
  });

  it('8:30 pm EDT is still today in summer', () => {
    expect(fmtDate(new Date('2026-07-05T00:30:00Z'))).toBe('Jul 4, 2026');
  });

  it('agrees with fmtFullDate across a whole day', () => {
    for (let h = 0; h < 24; h++) {
      const d = new Date(Date.UTC(2026, 10, 8, h, 15));
      const day = fmtDate(d).match(/ (\d+),/)?.[1];
      expect(fmtFullDate(d)).toContain(` ${day}, 2026`);
    }
  });

  it('reads a Firestore Timestamp, and says unknown for nothing', () => {
    const ts = { toDate: () => new Date('2026-11-09T04:59:00Z') };
    expect(fmtDate(ts)).toBe('Nov 8, 2026');
    expect(fmtDate(null)).toBe('unknown');
  });
});
