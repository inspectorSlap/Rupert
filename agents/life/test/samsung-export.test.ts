import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { parseCsv, samsungTime, parseSamsungExport } from '../src/ingest/samsung-export';

const csv = (stream: string, headers: string[], rows: string[][]) => ({
  [`com.samsung.${stream}.20150101000000.csv`]: [`com.samsung.${stream},6312019,3`, headers.join(','), ...rows.map(r => r.join(','))].join('\n') + '\n',
});
const S = 'com.samsung.health.sleep.';

describe('parseCsv / samsungTime', () => {
  it('handles quoted commas and escaped quotes', () => {
    expect(parseCsv('a,"b,c","d ""e"""\n1,2,3\n')).toEqual([['a', 'b,c', 'd "e"'], ['1', '2', '3']]);
  });
  it('UTC + "UTC-0400" → local date and hour', () => {
    expect(samsungTime('2015-10-06 02:54:00.000', 'UTC-0400')).toMatchObject({ date: '2015-10-05', hour: 22 });
  });
});

describe('parseSamsungExport', () => {
  const files = {
    ...csv('shealth.sleep', [`${S}start_time`, `${S}end_time`, `${S}time_offset`, `${S}datauuid`, 'sleep_duration'], [
      ['2015-08-14 03:00:00.000', '2015-08-14 06:00:00.000', 'UTC-0400', 'n1', '180'],
      ['2015-08-14 06:30:00.000', '2015-08-14 10:00:00.000', 'UTC-0400', 'n2', '210'],
      ['2015-08-14 18:00:00.000', '2015-08-14 19:00:00.000', 'UTC-0400', 'nap', '60'],
      ['2015-05-10 03:43:00.000', '2015-05-10 10:00:30.000', 'UTC-0400', 'p1', '377'],
    ]),
    ...csv('health.sleep_stage', ['start_time', 'end_time', 'stage', 'sleep_id'], [
      ['2015-08-14 03:00:00.000', '2015-08-14 04:00:00.000', '40002', 'n1'],
      ['2015-08-14 04:00:00.000', '2015-08-14 05:00:00.000', '40003', 'n1'],
      ['2015-08-14 05:00:00.000', '2015-08-14 06:00:00.000', '40004', 'n1'],
      ['2015-08-14 06:30:00.000', '2015-08-14 10:00:00.000', '40002', 'n2'],
      ['2015-05-10 03:43:00.000', '2015-05-10 05:43:00.000', '40002', 'p1'],
    ]),
    ...csv('shealth.vitality_score', ['day_time', 'shr_value', 'shrv_value', 'total_score', 'sleep_regularity'], [
      ['2015-08-14 00:00:00.000', '61.0', '101.0', '73.62345', '72.50234'],
    ]),
    ...csv('shealth.tracker.pedometer_day_summary', ['day_time', 'step_count', 'deviceuuid'], [
      ['2015-08-14 00:00:00.000', '10100', 'phone'], ['2015-08-14 00:00:00.000', '10125', 'watch'],
    ]),
    ...csv('health.respiratory_rate', ['start_time', 'time_offset', 'average'], [
      ['2015-08-14 02:00:00.000', 'UTC-0400', '18.0'],
      ['2015-08-14 08:00:00.000', 'UTC-0400', '16.0'],
    ]),
  };
  const days = parseSamsungExport(files);

  it('merges a night split into two sessions; drops the daytime nap', () => {
    expect(days['2015-08-14'].sleep).toMatchObject({ inBedMinutes: 390, asleepMinutes: 390, deepMinutes: 60, remMinutes: 60, lightMinutes: 270 });
  });
  it('partial stage coverage → asleep and stages unknown (null), in-bed kept', () => {
    expect(days['2015-05-10'].sleep).toMatchObject({ inBedMinutes: 378, asleepMinutes: null, deepMinutes: null });
  });
  it('vitality gives the nightly sleeping HR/HRV for its day', () => {
    expect(days['2015-08-14']).toMatchObject({ sleepingHr: 61, sleepingHrv: 101, vitalityScore: 73.6, sleepRegularity: 72.5 });
  });
  it('steps take the max across devices', () => {
    expect(days['2015-08-14'].steps).toBe(10125);
  });
  it('an evening respiratory reading rolls onto the wake day', () => {
    expect(days['2015-08-14'].respiratoryRate).toBe(17);
    expect(days['2015-08-13']).toBeUndefined();
  });
  it('a stream with no readings stays null — never 0', () => {
    expect(days['2015-08-14'].spo2Mean).toBeNull();
    expect(days['2015-08-14'].stressMean).toBeNull();
  });
  it('is tagged as its own source', () => {
    expect(days['2015-08-14'].source).toBe('samsung-health-export');
  });
});
