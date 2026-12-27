import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { admin } from '../src/firestore/admin';
import { deriveSteps, deriveBody, deriveHrv, deriveSleep, computeNightlyHrv } from '../src/signals/derive/health';
import { deriveHysteresis, deriveReading } from '../src/signals/derive/environment';

const Ts = admin.firestore.Timestamp;

describe('signal derivations', () => {
  it('steps: the scalar recordSteps arbitrated, plus the freshest source as the winner', () => {
    const doc = { steps: 219, stepsBySource: {
      ultrahuman_daily: { value: 199, asOf: Ts.fromMillis(1000) },
      android_bridge:   { value: 219, asOf: Ts.fromMillis(5000) },
    } };
    const out = deriveSteps('2015-10-10', doc);
    expect(out.steps).toBe(219);
    expect(out.winner).toBe('android_bridge');
    expect(out.winnerAsOf).toBe(new Date(5000).toISOString());
  });

  it('steps: absent = null (no-data datapoint), never 0', () => {
    expect(deriveSteps('2015-10-10', {}).steps).toBeNull();
  });

  it('body: the delta vs the previous weigh-in (D8 — a 1–2 lb jump is the bloat signal)', () => {
    const out = deriveBody({ date: '2015-10-09', weight_lb: 141.7, source: 'healthconnect' }, { date: '2015-10-07', weight_lb: 140.0 });
    expect(out.deltaLb).toBe(1.7);
    expect(out.previousDate).toBe('2015-10-07');
    expect(deriveBody({ date: '2015-10-09', weight_lb: 141.7 }, null).deltaLb).toBeNull();
  });

  it('hrv: identical to computeNightlyHrv over the prior window (the brief\'s numbers)', () => {
    const recent = [
      { date: '2015-10-03', avgSleepHrv: 100 }, { date: '2015-10-08', avgSleepHrv: 110 }, { date: '2015-10-09', avgSleepHrv: 90 },
      { date: '2015-09-15', avgSleepHrv: 120 },
    ];
    const out = deriveHrv('2015-10-10', { avgSleepHrv: 97, hrvAvg: 95 }, recent);
    expect(out).toEqual({ ...computeNightlyHrv({ avgSleepHrv: 97, date: '2015-10-10' }, recent), hrvAvg: 95, intradaySpotAvgMs: null });
    expect(out.sevenDayBaselineMs).toBe(100);
    expect(out.thirtyDayBaselineMs).toBe(105);
  });

  it('sleep: passthrough verbatim, minus write bookkeeping', () => {
    const out = deriveSleep({ sessionDate: '2015-10-10', sleepScore: 75, createdAt: 1, updatedAt: 2, wakeConfirmedEnd: 'x' });
    expect(out).toEqual({ sessionDate: '2015-10-10', sleepScore: 75, wakeConfirmedEnd: 'x', hoursEdited: null });
  });
  describe('sleep: hours Operator edited', () => {
    const ring = (startTime: string, endTime: string, extra: Record<string, unknown> = {}) => ({ sessionDate: endTime.slice(0, 10), source: 'ultrahuman', startTime, endTime, ...extra });
    it('11-29: start edited; Health Connect still holds the ring\'s 10:57 PM detection beside it', () => {
      const doc = ring('2015-11-29T06:06:29Z', '2015-11-29T12:59:00Z', { healthConnectSessions: [
        { startTime: '2015-11-29T04:57:00Z', endTime: '2015-11-29T12:59:00Z', totalDurationMinutes: 482 },
        { startTime: '2015-11-29T06:06:29Z', endTime: '2015-11-29T12:59:00Z', totalDurationMinutes: 412 },
      ] });
      expect(deriveSleep(doc).hoursEdited).toEqual({ start: true, end: false, ringDetected: { startTime: '2015-11-29T04:57:00Z', endTime: '2015-11-29T12:59:00Z' } });
    });
    it('11-27: start edited, the ring\'s detection already replaced in Health Connect → edited, detection unknown', () => {
      const doc = ring('2015-11-27T04:51:53Z', '2015-11-27T11:46:00Z', { healthConnectSessions: [{ startTime: '2015-11-27T04:51:53Z', endTime: '2015-11-27T11:46:00Z', totalDurationMinutes: 414 }] });
      expect(deriveSleep(doc).hoursEdited).toEqual({ start: true, end: false, ringDetected: null });
    });
    it('the ring\'s own hours (11-26: whole minutes; Health Connect\'s shorter end is only its sync timing) → null', () => {
      const doc = ring('2015-11-26T02:21:00Z', '2015-11-26T12:04:00Z', { healthConnectSessions: [{ startTime: '2015-11-26T02:21:00Z', endTime: '2015-11-26T11:52:00Z', totalDurationMinutes: 571 }] });
      expect(deriveSleep(doc).hoursEdited).toBeNull();
    });
    it('an edited end is marked as the end', () => {
      expect(deriveSleep(ring('2015-11-20T06:26:00Z', '2015-11-20T12:07:42Z')).hoursEdited).toEqual({ start: false, end: true, ringDetected: null });
    });
    it('only ring nights: a record from another source is never marked', () => {
      expect(deriveSleep({ sessionDate: '2015-08-01', startTime: '2015-08-01T04:51:53Z', endTime: '2015-08-01T11:46:00Z' }).hoursEdited).toBeNull();
    });
  });

  it('hysteresis: the value is the rule STATE, not the sample (a firing rule on a +2.8 reading stays firing)', () => {
    const rules: any[] = [{ id: 'bz-sustained', label: 'Bz sustained', dataPoint: 'bz', fireWhen: '<=', fireValue: -5, clearWhen: '>', clearValue: -1, severity: 'warning', sustainMinutes: 45, cooldownMinutes: 180 }];
    const state: any = { 'bz-sustained': { state: 'firing', enteredAt: Ts.fromMillis(0), lastValue: -6 } };
    const out = deriveHysteresis(rules, state, { bz: 2.81 }, new Date(10_000));
    expect(out.anyFiring).toBe(true);
    expect(out.rules[0]).toMatchObject({ ruleId: 'bz-sustained', state: 'firing', value: 2.81 });
    expect(out.rules[0].limits).toBe('fire <= -5 · clear > -1 · sustain 45m · cooldown 180m');
  });

  it('reading passthrough keeps the reading time', () => {
    expect(deriveReading({ value: 1e-6, unit: 'W/m2', label: 'C1', timestamp: new Date(0) }).readingAt).toBe(new Date(0).toISOString());
  });
});
