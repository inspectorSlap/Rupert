import { describe, it, expect } from 'vitest';
import { admin } from '../src/firestore/admin';
import { mapUltrahumanDay } from '../src/ingest/ultrahuman';

const Ts = admin.firestore.Timestamp;
const asOf = Ts.fromMillis(Date.UTC(2026, 8, 15, 12, 0, 0));
const DATE = '2026-09-15';

const fullSleepDay = () => ({
  Sleep: {
    bedtime_start: 1_757_900_000,
    bedtime_end: 1_757_920_000,
    sleep_score: { score: 81 },
    total_sleep: { minutes: 420 },
    rem_sleep: { minutes: 90 },
    deep_sleep: { minutes: 70 },
    light_sleep: { minutes: 240 },
    sleep_efficiency: { percentage: 92 },
    restorative_sleep: { percentage: 40 },
    average_body_temperature: { celsius: 36.4 },
    sleep_graph: {
      data: [
        { type: 'deep_sleep', start: 1_757_900_000, end: 1_757_901_000 },
        { type: 'rem_sleep', start: 1_757_901_000, end: 1_757_902_000 },
      ],
    },
  },
  hrv: {
    avg: 45,
    values: [
      { value: 44, timestamp: 1_757_900_500 },
      { value: 0, timestamp: 1_757_900_600 },
      { value: 46, timestamp: 'bad' },
      { value: 48, timestamp: 1_757_900_700 },
    ],
  },
  steps: { total: 1200, values: [{ value: 500, timestamp: 1_757_900_000 }, { value: 700, timestamp: 1_757_900_700 }] },
  sleep_rhr: { value: 52 },
  avg_sleep_hrv: { value: 43 },
  morning_alertness: { value: 120, status: 'calculated' },
  temp: { values: [{}, {}, {}] },
  hr: { values: [{ value: 60, timestamp: 1 }, { value: 66, timestamp: 2 }] },
  recovery_index: { value: 75 },
});

describe('mapUltrahumanDay — sleep session', () => {
  it('maps a full sleep day into a sessionDate-keyed session with mapped stages', () => {
    const r = mapUltrahumanDay(fullSleepDay(), DATE, asOf);
    expect(r.sleepSession).not.toBeNull();
    expect(r.sleepSession.sessionDate).toBe(DATE);
    expect(r.sleepSession.sessions).toHaveLength(1);
    expect(r.sleepSession.sleepScore).toBe(81);
    expect(r.sleepSession.totalDurationMinutes).toBe(420);
    expect(r.sleepSession.remMinutes).toBe(90);
    expect(r.sleepSession.bodyTempC).toBe(36.4);
    expect(r.sleepSession.source).toBe('ultrahuman');
    expect(r.sleepSession.stages.map((s: any) => s.type)).toEqual(['DEEP_SLEEP', 'REM']);
    expect(r.sleepSession.stages[0].durationMinutes).toBeTypeOf('number');
  });

  it('no Sleep metric → sleepSession is null but dailyMetrics is still built', () => {
    const r = mapUltrahumanDay({ steps: { total: 300 } }, DATE, asOf);
    expect(r.sleepSession).toBeNull();
    expect(r.dailyMetrics.steps).toBe(300);
  });

  it('Sleep present but no bedtime_start → sleepSession null (incomplete record)', () => {
    const r = mapUltrahumanDay({ Sleep: { sleep_score: { score: 5 } } }, DATE, asOf);
    expect(r.sleepSession).toBeNull();
  });
});

describe('mapUltrahumanDay — morningAlertnessStatus (the provisional↔final flag)', () => {
  it("maps status 'calculated' (final)", () => {
    const r = mapUltrahumanDay(fullSleepDay(), DATE, asOf);
    expect(r.dailyMetrics.morningAlertnessStatus).toBe('calculated');
    expect(r.dailyMetrics.morningAlertnessMin).toBe(120);
  });

  it("maps status 'pending' (provisional — night not final) and a null value", () => {
    const byType = { ...fullSleepDay(), morning_alertness: { value: null, status: 'pending' } };
    const r = mapUltrahumanDay(byType, DATE, asOf);
    expect(r.dailyMetrics.morningAlertnessStatus).toBe('pending');
    expect(r.dailyMetrics.morningAlertnessMin).toBeNull();
  });

  it('no morning_alertness metric (no-sleep day) → status null, min null', () => {
    const r = mapUltrahumanDay({ steps: { total: 10 } }, DATE, asOf);
    expect(r.dailyMetrics.morningAlertnessStatus).toBeNull();
    expect(r.dailyMetrics.morningAlertnessMin).toBeNull();
  });
});

describe('mapUltrahumanDay — HRV readings', () => {
  it('keeps only positive numeric values with numeric timestamps, as Firestore Timestamps', () => {
    const r = mapUltrahumanDay(fullSleepDay(), DATE, asOf);
    expect(r.hrvReadings).toHaveLength(2);
    expect(r.hrvReadings.map((h: any) => h.rmssd)).toEqual([44, 48]);
    expect(r.hrvReadings[0].timestamp).toBeInstanceOf(Ts);
    expect(r.hrvReadings[0].unit).toBe('ms');
  });

  it('no hrv metric → empty array (not null)', () => {
    const r = mapUltrahumanDay({ steps: { total: 1 } }, DATE, asOf);
    expect(r.hrvReadings).toEqual([]);
  });
});

describe('mapUltrahumanDay — dailyMetrics null-is-a-datapoint + derivations', () => {
  it('absent metrics map to null (no proxy substitution)', () => {
    const r = mapUltrahumanDay({}, DATE, asOf);
    expect(r.dailyMetrics.restingHeartRate).toBeNull();
    expect(r.dailyMetrics.hrvAvg).toBeNull();
    expect(r.dailyMetrics.steps).toBeNull();
    expect(r.dailyMetrics.recoveryIndex).toBeNull();
    expect(r.dailyMetrics.currentHeartRate).toBeNull();
    expect(r.tempReadingCount).toBe(0);
  });

  it('steps total falls back to the sum of the series when .total is absent', () => {
    const r = mapUltrahumanDay({ steps: { values: [{ value: 100 }, { value: 50 }] } }, DATE, asOf);
    expect(r.dailyMetrics.steps).toBe(150);
  });

  it('hrvAvg prefers hrv.avg over avg_sleep_hrv; currentHeartRate is the last hr reading', () => {
    const r = mapUltrahumanDay(fullSleepDay(), DATE, asOf);
    expect(r.dailyMetrics.hrvAvg).toBe(45);
    expect(r.dailyMetrics.avgSleepHrv).toBe(43);
    expect(r.dailyMetrics.currentHeartRate).toBe(66);
    expect(r.tempReadingCount).toBe(3);
  });
});

describe('mapUltrahumanDay — KNOWN fragility (documented, not yet fixed)', () => {
  it.fails('a malformed sleep_graph segment should be skipped, not crash the mapper', () => {
    const byType = {
      Sleep: { bedtime_start: 1_757_900_000, bedtime_end: 1_757_920_000, sleep_graph: { data: [{ type: 'deep_sleep' }] } },
    };
    expect(() => mapUltrahumanDay(byType, DATE, asOf)).not.toThrow();
  });
});

describe('mapUltrahumanDay — sleep-extended fields', () => {
  const extended = () => ({
    ...fullSleepDay(),
    Sleep: {
      ...fullSleepDay().Sleep,
      toss_turn: { title: 'Tosses and turns during sleep', subtitle: 'Your movement patterns during sleep indicate slight restlessness.', value: 8 },
      temperature_deviation: { celsius: 0.2284997005660756, contributor: 90.0 },
      hr_drop: { time: '6:35 AM', badge: { id: 'warning', text: 'Needs attention', type: 'warning' } },
      time_in_bed: { minutes: 415, hours: 6, remaining_minutes: 55 },
      sleep_cycles: { cycles: [{ cycleType: 'none' }, { cycleType: 'full' }, { cycleType: 'full' }, { cycleType: 'full' }, { cycleType: 'partial' }] },
      summary: [{ title: 'Sleep Efficiency', state: 'good', score: 75.0 }, { title: 'Restfulness', state: 'needs_attention', score: 40 }],
      score_trend: { day_avg: 75, week_avg: 77, month_avg: 76, year_avg: 76 },
      spo2: null,
    },
    movements: { value: 8 },
    weekly_active_minutes: { value: 210 },
  });

  it('maps restlessness, temp deviation, HR-drop timing, time in bed, cycles, contributors, trend', () => {
    const { sleepSession, dailyMetrics } = mapUltrahumanDay(extended(), DATE, asOf);
    expect(sleepSession.tossTurns).toBe(8);
    expect(sleepSession.tossTurnsNote).toMatch(/slight restlessness/);
    expect(sleepSession.tempDeviationC).toBe(0.23);
    expect(sleepSession.hrDropTime).toBe('6:35 AM');
    expect(sleepSession.hrDropBadge).toBe('Needs attention');
    expect(sleepSession.timeInBedMinutes).toBe(415);
    expect(sleepSession.sleepCycles).toBe(4);
    expect(sleepSession.scoreContributors).toEqual([{ title: 'Sleep Efficiency', state: 'good', score: 75 }, { title: 'Restfulness', state: 'needs_attention', score: 40 }]);
    expect(sleepSession.scoreTrend).toEqual({ day: 75, week: 77, month: 76, year: 76 });
    expect(dailyMetrics.movements).toBe(8);
    expect(dailyMetrics.weeklyActiveMinutes).toBe(210);
  });

  it('absent extended metrics map to null (no-data datapoint), never a substitute', () => {
    const { sleepSession, dailyMetrics } = mapUltrahumanDay(fullSleepDay(), DATE, asOf);
    expect(sleepSession.tossTurns).toBeNull();
    expect(sleepSession.hrDropTime).toBeNull();
    expect(sleepSession.scoreContributors).toBeNull();
    expect(dailyMetrics.movements).toBeNull();
  });
});
