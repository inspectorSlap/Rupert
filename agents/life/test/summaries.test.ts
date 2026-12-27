import { vi } from 'vitest';
vi.mock('../src/profile/settings', async () => {
  const { default: defaults } = await import('../src/profile/defaults.json');
  return { settings: { ...defaults, cleanStart: '2026-09-15' } };
});
import { describe, it, expect } from 'vitest';
import { summaryPeriod, dueSummaries } from '../src/brain/summaries';

describe('summaries (Sprint D) — event-keyed periods, no wall clock', () => {
  it('weekly covers the 7 days before the woken day; monthly the previous calendar month', () => {
    expect(summaryPeriod('weekly', '2026-10-11')).toEqual({ key: 'week-2026-10-04', from: '2026-10-04', to: '2026-10-10', prevFrom: '2026-09-27', prevTo: '2026-10-03' });
    expect(summaryPeriod('monthly', '2026-11-01')).toEqual({ key: 'month-2026-10', from: '2026-10-01', to: '2026-10-31', prevFrom: '2026-09-01', prevTo: '2026-09-30' });
    expect(summaryPeriod('monthly', '2027-01-02').key).toBe('month-2026-12');
  });
  it('weekly is due on a Sunday wake; monthly on the first wake of a month not yet summarized', () => {
    expect(dueSummaries('2026-10-11', 'month-2026-09')).toEqual(['weekly']);          // Sunday, Sept done
    expect(dueSummaries('2026-10-10', 'month-2026-09')).toEqual([]);                  // Saturday
    expect(dueSummaries('2026-11-02', 'month-2026-09')).toEqual(['monthly']);         // Oct not yet done
    expect(dueSummaries('2026-11-01', 'month-2026-09')).toEqual(['weekly', 'monthly']);
  });
});

describe('summaries clean-data gate (D7)', () => {
  it('a period before CLEAN_DATA_START yields no comparison; a straddling period is clipped', async () => {
    const mod = await import('../src/brain/summaries');
    const { SignalReader } = await import('../src/signals/reader');
    const rows = Array.from({ length: 60 }, (_, i) => { const d = new Date(Date.UTC(2026, 7, 10 + i)); return { key: d.toISOString().slice(0, 10), value: { nightlyHrvMs: d.toISOString() < '2026-09-15' ? 300 : 100 } }; });
    const orig = SignalReader.series;
    (SignalReader as any).series = async (_id: string, w: { from: string; to: string }) => rows.filter(r => r.key >= w.from && r.key <= w.to);
    try {
      const stats = await mod.periodStats({ from: '2026-09-01', to: '2026-09-30', prevFrom: '2026-08-01', prevTo: '2026-08-31' });
      const hrv = stats.find(s => s.label === 'nightly HRV')!;
      expect(hrv.median).toBe(100);          // only 09-15..09-30 counted — the corrupt 300s are gone
      expect(hrv.n).toBe(16);
      expect(hrv.prevMedian).toBeNull();     // August is entirely pre-clean
      expect(hrv.delta).toBeNull();
      expect(mod.formatPeriodStats('monthly', { from: '2026-09-01', to: '2026-09-30' }, stats)).toContain('no clean comparison period yet');
    } finally { (SignalReader as any).series = orig; }
  });
});
