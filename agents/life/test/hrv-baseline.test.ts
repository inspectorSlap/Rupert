import { describe, it, expect } from 'vitest';
import { computeNightlyHrv } from '../src/signals/derive/health';

describe('computeNightlyHrv', () => {
  it('computes nightly, baseline (rounded mean), delta%, and passes through dataDate', () => {
    const r = computeNightlyHrv(
      { avgSleepHrv: 50, date: '2026-09-15' },
      [{ avgSleepHrv: 40 }, { avgSleepHrv: 42 }, { avgSleepHrv: 38 }],
    );
    expect(r.nightlyHrvMs).toBe(50);
    expect(r.sevenDayBaselineMs).toBe(40);
    expect(r.deltaPct).toBe(25);
    expect(r.dataDate).toBe('2026-09-15');
  });

  it('negative delta when the night is below baseline', () => {
    const r = computeNightlyHrv({ avgSleepHrv: 30 }, [{ avgSleepHrv: 40 }, { avgSleepHrv: 40 }]);
    expect(r.deltaPct).toBe(-25);
  });

  it('latest null → nightly & delta null, dataDate null (baseline still computed from recent)', () => {
    const r = computeNightlyHrv(null, [{ avgSleepHrv: 40 }, { avgSleepHrv: 60 }]);
    expect(r.nightlyHrvMs).toBeNull();
    expect(r.deltaPct).toBeNull();
    expect(r.dataDate).toBeNull();
    expect(r.sevenDayBaselineMs).toBe(50);
  });

  it('empty recent → baseline null, delta null', () => {
    const r = computeNightlyHrv({ avgSleepHrv: 50, date: '2026-09-15' }, []);
    expect(r.sevenDayBaselineMs).toBeNull();
    expect(r.deltaPct).toBeNull();
  });

  it('non-numeric entries in recent are dropped before averaging', () => {
    const r = computeNightlyHrv({ avgSleepHrv: 60 }, [
      { avgSleepHrv: 'x' as unknown as number },
      {},
      { avgSleepHrv: 60 },
    ]);
    expect(r.sevenDayBaselineMs).toBe(60);
  });

  it('baseline of 0 → delta null (divide-by-zero guard)', () => {
    const r = computeNightlyHrv({ avgSleepHrv: 50 }, [{ avgSleepHrv: 0 }]);
    expect(r.sevenDayBaselineMs).toBe(0);
    expect(r.deltaPct).toBeNull();
  });

  it('nightly present but non-number field → nightly null', () => {
    const r = computeNightlyHrv({ avgSleepHrv: undefined, date: '2026-09-15' }, [{ avgSleepHrv: 40 }]);
    expect(r.nightlyHrvMs).toBeNull();
    expect(r.deltaPct).toBeNull();
  });

  it('dated recent → 7-day + 30-day calendar windows, week-vs-month trend, tonight EXCLUDED', () => {
    const r = computeNightlyHrv(
      { avgSleepHrv: 85, date: '2026-09-14' },
      [
        { avgSleepHrv: 85, date: '2026-09-14' },
        { avgSleepHrv: 90, date: '2026-09-13' },
        { avgSleepHrv: 90, date: '2026-09-12' },
        { avgSleepHrv: 100, date: '2026-08-21' },
        { avgSleepHrv: 100, date: '2026-08-20' },
        { avgSleepHrv: 999, date: '2026-07-01' },
      ],
    );
    expect(r.nightlyHrvMs).toBe(85);
    expect(r.sevenDayBaselineMs).toBe(90);
    expect(r.thirtyDayBaselineMs).toBe(95);
    expect(r.deltaPct).toBe(-6);
    expect(r.weekVsMonthPct).toBe(-5);
  });

  it('undated recent (legacy) → 30-day mirrors the plain mean, week-vs-month is 0', () => {
    const r = computeNightlyHrv({ avgSleepHrv: 50, date: '2026-09-15' }, [{ avgSleepHrv: 40 }, { avgSleepHrv: 60 }]);
    expect(r.sevenDayBaselineMs).toBe(50);
    expect(r.thirtyDayBaselineMs).toBe(50);
    expect(r.weekVsMonthPct).toBe(0);
  });
});
