import { describe, it, expect } from 'vitest';
import { stripDoubleSourceHrv } from '../src/brain/hrv-source';

describe('stripDoubleSourceHrv', () => {
  it('strips the narratable HRV numbers from an HRV-analysis payload, keeps trigger flags', () => {
    const payload = {
      signalId: 'GkZH', signalName: 'HRV Analysis', dataPoint: 'baselineDrop25', value: true,
      activeThresholds: 'HRV: fires when baselineDrop25 = true',
      fullResult: {
        available: true, sessionDate: '2026-09-15',
        todayAvgRmssd: 68, sevenDayAvgRmssd: 93, baselineDropPct: 27,
        absoluteLow: false, baselineDrop25: true, baselineDrop15: true,
      },
    };
    const out = stripDoubleSourceHrv(payload) as any;

    expect(out.fullResult.todayAvgRmssd).toBeUndefined();
    expect(out.fullResult.sevenDayAvgRmssd).toBeUndefined();
    expect(out.fullResult.baselineDropPct).toBeUndefined();
    expect(out.fullResult.baselineDrop25).toBe(true);
    expect(out.fullResult.baselineDrop15).toBe(true);
    expect(out.fullResult.absoluteLow).toBe(false);
    expect(out.fullResult.available).toBe(true);
    expect(out.fullResult.sessionDate).toBe('2026-09-15');
    expect(out.signalName).toBe('HRV Analysis');
    expect(out.dataPoint).toBe('baselineDrop25');
    expect(out.activeThresholds).toContain('baselineDrop25');
  });

  it('serializes with NO stray HRV value the producer could narrate', () => {
    const payload = { fullResult: { todayAvgRmssd: 68, sevenDayAvgRmssd: 93, baselineDropPct: 27, baselineDrop25: true } };
    const json = JSON.stringify(stripDoubleSourceHrv(payload));
    expect(json).not.toContain('68');
    expect(json).not.toContain('93');
    expect(json).not.toContain('27');
    expect(json).toContain('baselineDrop25');
  });

  it('does not mutate the input object', () => {
    const payload = { fullResult: { todayAvgRmssd: 68, baselineDrop25: true } };
    stripDoubleSourceHrv(payload);
    expect(payload.fullResult.todayAvgRmssd).toBe(68);
  });

  it('leaves a non-HRV payload (e.g. sleep) unchanged', () => {
    const payload = { fullResult: { sleepScore: 83, totalDurationMinutes: 476 }, category: 'health' };
    const out = stripDoubleSourceHrv(payload) as any;
    expect(out).toEqual(payload);
    expect(out.fullResult.sleepScore).toBe(83);
  });

  it('is a safe no-op for payloads with no fullResult', () => {
    expect(stripDoubleSourceHrv({ foo: 1 })).toEqual({ foo: 1 });
    expect(stripDoubleSourceHrv(null)).toBeNull();
    expect(stripDoubleSourceHrv(undefined)).toBeUndefined();
    expect(stripDoubleSourceHrv({ fullResult: null })).toEqual({ fullResult: null });
  });
});
