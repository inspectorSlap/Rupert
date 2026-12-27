import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { pairedSeries, buildCorrelationSection } from '../src/research/engine';

const PRIMARY = 'hrv.nightly';
const KP = 'solar.kp-elevated.firingMin';
const BZ = 'solar.bz-sustained.firingMin';
const history = Array.from({ length: 21 }, (_, i) => {
  const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
  const hrv = i % 3 === 0 ? null : 70 + (i % 5) * 4;
  return {
    date,
    contextValues: {
      [PRIMARY]: hrv,
      [KP]: (i * 37) % 240,
      [BZ]: i === 1 || i === 2 ? null : (i * 11) % 90,
    },
  };
});

describe('research prompt paired n', () => {
  it('pairs only nights with both values present', () => {
    expect(pairedSeries(history, PRIMARY, KP)).toHaveLength(14);
    expect(pairedSeries(history, PRIMARY, BZ)).toHaveLength(12);
  });

  it('states the window in days and each r with its paired n, never the day count as paired', () => {
    const section = buildCorrelationSection({ [KP]: -0.1264, [BZ]: 0.2 }, history, PRIMARY);
    expect(section).toContain('21-day window');
    expect(section).toContain(`${KP}: r=-0.126 (n=14)`);
    expect(section).toContain(`${BZ}: r=0.200 (n=12)`);
    expect(section).not.toMatch(/21 distinct nights of paired data/);
    expect(section).not.toMatch(/n=21/);
  });

  it('falls back to the collecting line when there are no correlations', () => {
    expect(buildCorrelationSection({}, history, PRIMARY)).toContain('Not enough paired history yet');
  });
});
