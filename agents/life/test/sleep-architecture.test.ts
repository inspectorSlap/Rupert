import { describe, it, expect } from 'vitest';
import { readSleepArchitecture } from '../src/health/sleep-architecture';
import { localDate } from '../src/utils/date';

describe('no session', () => {
  it('null and undefined sessions return null', () => {
    expect(readSleepArchitecture(null)).toBeNull();
    expect(readSleepArchitecture(undefined)).toBeNull();
  });

  it('non-object sessions return null', () => {
    expect(readSleepArchitecture('not-an-object')).toBeNull();
    expect(readSleepArchitecture(42)).toBeNull();
  });
});

describe('stage totals: stored total first, stages[] as fallback', () => {
  it('uses stored deep/rem/light totals even when stages[] disagrees', () => {
    const r = readSleepArchitecture({
      deepMinutes: 50, remMinutes: 70, lightMinutes: 200,
      stages: [
        { type: 'DEEP_SLEEP', durationMinutes: 10 },
        { type: 'REM', durationMinutes: 10 },
        { type: 'LIGHT_SLEEP', durationMinutes: 10 },
      ],
    });
    expect(r!.deepMin).toBe(50);
    expect(r!.remMin).toBe(70);
    expect(r!.lightMin).toBe(200);
  });

  it('uses stored totals when stages[] is absent', () => {
    const r = readSleepArchitecture({ deepMinutes: 50, remMinutes: 70, lightMinutes: 200 });
    expect([r!.deepMin, r!.remMin, r!.lightMin]).toEqual([50, 70, 200]);
  });

  it('sums matching stages[] entries when the stored total is absent', () => {
    const r = readSleepArchitecture({
      stages: [
        { type: 'DEEP_SLEEP', durationMinutes: 20 },
        { type: 'DEEP_SLEEP', durationMinutes: 25 },
        { type: 'REM', durationMinutes: 40 },
        { type: 'LIGHT_SLEEP', durationMinutes: 180 },
        { type: 'AWAKE', durationMinutes: 9 },
      ],
    });
    expect(r!.deepMin).toBe(45);
    expect(r!.remMin).toBe(40);
    expect(r!.lightMin).toBe(180);
  });

  it('a stored total of 0 is a real value, not absent', () => {
    const r = readSleepArchitecture({ deepMinutes: 0, stages: [{ type: 'DEEP_SLEEP', durationMinutes: 30 }] });
    expect(r!.deepMin).toBe(0);
  });
});

describe('awakeMin comes only from AWAKE stages', () => {
  it('sums AWAKE stage entries and ignores top-level awake-like fields', () => {
    const r = readSleepArchitecture({
      awakeMinutes: 999,
      stages: [
        { type: 'AWAKE', durationMinutes: 5 },
        { type: 'AWAKE', durationMinutes: 7 },
        { type: 'LIGHT_SLEEP', durationMinutes: 100 },
      ],
    });
    expect(r!.awakeMin).toBe(12);
  });

  it('is null when there are no AWAKE stages, even with a top-level awake field', () => {
    const r = readSleepArchitecture({
      awakeMinutes: 15,
      stages: [{ type: 'REM', durationMinutes: 60 }],
    });
    expect(r!.awakeMin).toBeNull();
  });
});

describe('sleepScore', () => {
  it('is null when absent or exactly 0, and the value when positive', () => {
    expect(readSleepArchitecture({})!.sleepScore).toBeNull();
    expect(readSleepArchitecture({ sleepScore: 0 })!.sleepScore).toBeNull();
    expect(readSleepArchitecture({ sleepScore: 83 })!.sleepScore).toBe(83);
  });
});

describe('totalMin', () => {
  it('prefers totalDurationMinutes over durationMinutes', () => {
    expect(readSleepArchitecture({ totalDurationMinutes: 430, durationMinutes: 400 })!.totalMin).toBe(430);
  });

  it('falls back to durationMinutes, and is null when neither is present', () => {
    expect(readSleepArchitecture({ durationMinutes: 400 })!.totalMin).toBe(400);
    expect(readSleepArchitecture({})!.totalMin).toBeNull();
  });
});

describe('night', () => {
  it('is sessionDate when it is a string', () => {
    expect(readSleepArchitecture({ sessionDate: '2026-11-07', startTime: '2026-11-06T23:10:00-05:00' })!.night)
      .toBe('2026-11-07');
  });

  it('is the local day it began when sessionDate is absent', () => {
    expect(readSleepArchitecture({ startTime: '2026-11-06T23:10:00-05:00' })!.night).toBe(localDate('2026-11-06T23:10:00-05:00'));
  });

  it('is null when neither is present', () => {
    expect(readSleepArchitecture({})!.night).toBeNull();
  });
});

describe('non-finite numbers are treated as absent', () => {
  it('ignores NaN, Infinity and -Infinity on stored totals and scores', () => {
    const r = readSleepArchitecture({
      sleepScore: NaN,
      totalDurationMinutes: Infinity,
      durationMinutes: -Infinity,
      deepMinutes: NaN,
      efficiencyPct: Infinity,
      restorativePct: NaN,
    });
    expect(r!.sleepScore).toBeNull();
    expect(r!.totalMin).toBeNull();
    expect(r!.efficiencyPct).toBeNull();
    expect(r!.restorativePct).toBeNull();
    expect(r!.deepMin).toBeNull();
  });

  it('a non-finite stored total falls back to the stages[] sum', () => {
    const r = readSleepArchitecture({
      deepMinutes: NaN,
      stages: [{ type: 'DEEP_SLEEP', durationMinutes: 30 }],
    });
    expect(r!.deepMin).toBe(30);
  });

  it('a non-finite stage duration adds nothing to the sum', () => {
    const r = readSleepArchitecture({
      stages: [
        { type: 'DEEP_SLEEP', durationMinutes: NaN },
        { type: 'DEEP_SLEEP', durationMinutes: 15 },
        { type: 'AWAKE', durationMinutes: Infinity },
        { type: 'AWAKE', durationMinutes: 4 },
      ],
    });
    expect(r!.deepMin).toBe(15);
    expect(r!.awakeMin).toBe(4);
  });
});

describe('no backing data is null, never 0', () => {
  it('an empty session yields null for every field', () => {
    expect(readSleepArchitecture({})).toEqual({
      night: null, sleepScore: null, totalMin: null, deepMin: null, remMin: null, lightMin: null,
      awakeMin: null, efficiencyPct: null, restorativePct: null,
    });
  });

  it('empty stages[] yields null, not 0', () => {
    const r = readSleepArchitecture({ stages: [] });
    expect([r!.deepMin, r!.remMin, r!.lightMin, r!.awakeMin]).toEqual([null, null, null, null]);
  });

  it('stages[] entries summing to an explicit 0 yield 0, while absent entries yield null', () => {
    const r = readSleepArchitecture({ stages: [{ type: 'DEEP_SLEEP', durationMinutes: 0 }] });
    expect(r!.deepMin).toBe(0);
    expect(r!.remMin).toBeNull();
  });

  it('stages[] with no entries of a type yields null for that field only', () => {
    const r = readSleepArchitecture({ stages: [{ type: 'REM', durationMinutes: 45 }] });
    expect(r!.deepMin).toBeNull();
    expect(r!.lightMin).toBeNull();
    expect(r!.remMin).toBe(45);
  });
});
