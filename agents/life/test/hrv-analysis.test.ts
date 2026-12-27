import { describe, it, expect } from 'vitest';
import { hrvAnalysisScript } from '../src/scripts/hrv-analysis';

const CONFIG = { absoluteLowMs: 25, baselineCriticalDropPct: 25, baselineWarningDropPct: 15 };
const days = (from: string, n: number, hrv: number) => Array.from({ length: n }, (_, i) => {
  const d = new Date(`${from}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - i);
  return { date: d.toISOString().slice(0, 10), avgSleepHrv: hrv };
});
const ctx = (sessionDate: string | null, metrics: any[]) => ({
  now: new Date(), config: CONFIG,
  getLatestSleepSession: async () => (sessionDate ? { id: sessionDate, sessionDate } : null),
  getRecentDailyMetrics: async () => metrics,
} as any);

describe('hrvAnalysisScript', () => {
  it('09-27 replay: the woken night has no nightly value yet → NO DATA, never yesterday', async () => {
    const metrics = [{ date: '2026-09-26', avgSleepHrv: 79 }, ...days('2026-09-25', 8, 111)];
    const r = await hrvAnalysisScript(ctx('2026-09-27', metrics));
    expect(r.available).toBe(false);
    expect(r.sessionDate).toBe('2026-09-27');
    expect(r.baselineDrop25 || r.baselineDrop15 || r.absoluteLow).toBe(false);
  });

  it('09-27 with the night in: +24% above baseline → nothing fires', async () => {
    const metrics = [{ date: '2026-09-27', avgSleepHrv: 133 }, ...days('2026-09-26', 7, 107)];
    const r = await hrvAnalysisScript(ctx('2026-09-27', metrics));
    expect(r).toMatchObject({ available: true, todayAvgRmssd: 133, sevenDayAvgRmssd: 107, baselineDropPct: -24 });
    expect(r.baselineDrop25 || r.baselineDrop15 || r.absoluteLow).toBe(false);
  });

  it('a 29% drop fires ONLY the significant tier (one item, not two)', async () => {
    const metrics = [{ date: '2026-09-26', avgSleepHrv: 79 }, ...days('2026-09-25', 7, 111)];
    const r = await hrvAnalysisScript(ctx('2026-09-26', metrics));
    expect(r.baselineDropPct).toBe(29);
    expect(r).toMatchObject({ baselineDrop25: true, baselineDrop15: false, absoluteLow: false });
  });

  it('a 20% drop fires only the mild tier', async () => {
    const metrics = [{ date: '2026-09-26', avgSleepHrv: 80 }, ...days('2026-09-25', 7, 100)];
    const r = await hrvAnalysisScript(ctx('2026-09-26', metrics));
    expect(r).toMatchObject({ baselineDrop25: false, baselineDrop15: true, absoluteLow: false });
  });

  it('critically low wins over the drop tiers', async () => {
    const metrics = [{ date: '2026-09-26', avgSleepHrv: 20 }, ...days('2026-09-25', 7, 100)];
    const r = await hrvAnalysisScript(ctx('2026-09-26', metrics));
    expect(r).toMatchObject({ absoluteLow: true, baselineDrop25: false, baselineDrop15: false });
  });

  it('no sleep session → NO DATA', async () => {
    const r = await hrvAnalysisScript(ctx(null, days('2026-09-26', 8, 100)));
    expect(r.available).toBe(false);
  });
});
