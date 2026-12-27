import { vi } from 'vitest';
vi.mock('../src/profile/settings', async () => {
  const { default: defaults } = await import('../src/profile/defaults.json');
  return { settings: { ...defaults, cleanStart: '2026-09-20' } };
});
import { describe, it, expect } from 'vitest';
import { judge, baselineWindow, CLEAN_DATA_START, MIN_BASELINE_N } from '../src/brain/notability';

const hist = Array.from({ length: 30 }, (_, i) => 100 + (i % 10) - 5);   // 95…104, median ~99.5

describe('notability (B3) — computed in code against personal baselines', () => {
  it('a value inside his range is normal (no news)', () => {
    expect(judge(101, hist)).toMatchObject({ level: 'normal', notable: false });
  });
  it('a far-out value is notable, graded by robust z', () => {
    expect(judge(60, hist)).toMatchObject({ level: 'exceptionally low', notable: true });
    expect(judge(140, hist)).toMatchObject({ level: 'exceptionally high', notable: true });
  });
  it('the tails of the normal band are context, not news', () => {
    const wide = [15, 37, 47, 48, 48, 53, 54, 60, 62, 66, 78, 81, 84, 90, 95, 96, 96, 96, 96, 102, 108, 108, 121, 148, 167];
    expect(judge(42, wide)).toMatchObject({ level: 'low end of range', notable: false, percentile: 8 });
  });
  it('too little history → no verdict, never a guess', () => {
    expect(judge(60, hist.slice(0, MIN_BASELINE_N - 1))).toMatchObject({ level: 'insufficient baseline', notable: false });
    expect(judge(null, hist)).toMatchObject({ level: 'no data', notable: false });
  });
  it('MAD of 0 falls back to the percentile', () => {
    expect(judge(51, Array(20).fill(50))).toMatchObject({ notable: true });
    expect(judge(50, Array(20).fill(50))).toMatchObject({ notable: false });
  });
  it('baseline window: clean-data gate (D7), widening to 90 days, excluding the judged day', () => {
    expect(baselineWindow('2026-10-10')).toEqual({ from: CLEAN_DATA_START, to: '2026-10-09' });
    expect(baselineWindow('2027-02-01')).toEqual({ from: '2026-11-03', to: '2027-01-31' });
  });
});
