import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn() }));
import { wakeComponent, phoneStepsComponent, briefComponent, WAKE_OVERDUE_MIN } from '../src/swarm/health-components';
import { stepsWinner } from '../src/ingest/health-store';

const NOW = Date.parse('2026-10-20T15:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const sleep = { sessionDate: '2026-10-20', totalMin: 419, armMin: 120 };

describe('wake: an armed sleep with no wake is red, naming the cause', () => {
  it('confirmed wake → green', () => expect(wakeComponent({ ...sleep, endTime: minsAgo(400), wakeConfirmedEnd: minsAgo(390), phoneStepsAt: minsAgo(5) }, NOW).status).toBe('green'));
  it('just woke → green; waiting past an hour → yellow', () => {
    expect(wakeComponent({ ...sleep, endTime: minsAgo(20), wakeConfirmedEnd: null, phoneStepsAt: minsAgo(5) }, NOW).status).toBe('green');
    expect(wakeComponent({ ...sleep, endTime: minsAgo(90), wakeConfirmedEnd: null, phoneStepsAt: minsAgo(5) }, NOW).status).toBe('yellow');
  });
  it(`overdue past ${WAKE_OVERDUE_MIN}m → red, blaming stale phone steps`, () => {
    const c = wakeComponent({ ...sleep, endTime: minsAgo(400), wakeConfirmedEnd: null, phoneStepsAt: '2026-10-18T11:15:00Z' }, NOW);
    expect(c.status).toBe('red');
    expect(c.detail).toMatch(/step records last arrived/);
  });
  it('a short sleep never arms', () => expect(wakeComponent({ ...sleep, totalMin: 60, endTime: minsAgo(400), wakeConfirmedEnd: null, phoneStepsAt: null }, NOW).status).toBe('green'));
});

describe('phone step feed', () => {
  it('overdue while the phone IS syncing names the steps, not the feed', () => {
    const c = wakeComponent({ ...sleep, endTime: minsAgo(400), wakeConfirmedEnd: null, phoneStepsAt: minsAgo(10) }, NOW);
    expect(c.status).toBe('red');
    expect(c.detail).toMatch(/The phone is syncing/);
    expect(c.detail).not.toMatch(/Likely cause/);

    expect(c.detail).toMatch(/wake signal has no wake/);
    expect(c.detail).not.toMatch(/counted/);
  });
  it("stale: names the phone's own step-read error; fresh: never", () => {
    const err = 'IllegalArgumentException: startTime must be before endTime';
    expect(phoneStepsComponent(minsAgo(5 * 60), NOW, err).detail).toContain(err);
    expect(phoneStepsComponent(minsAgo(10), NOW, 'SecurityException: x').detail).not.toContain('SecurityException');
  });
  it('fresh → green, 3h → yellow, 12h or none → red', () => {
    expect(phoneStepsComponent(minsAgo(30), NOW).status).toBe('green');
    expect(phoneStepsComponent(minsAgo(4 * 60), NOW).status).toBe('yellow');
    expect(phoneStepsComponent(minsAgo(13 * 60), NOW).status).toBe('red');
    expect(phoneStepsComponent(null, NOW).status).toBe('red');
    // Never connected is something to do, not an outage. A phone that was connected and went quiet still is one.
    expect(phoneStepsComponent(null, NOW, null, false)).toMatchObject({ status: 'yellow', detail: expect.stringContaining('no phone is connected') });
    expect(phoneStepsComponent(minsAgo(13 * 60), NOW, null, false).status).toBe('red');
  });
});

describe('missed briefs', () => {
  it('a past armed sleep with no brief is reported', () => {
    const c = briefComponent({ date: '2026-10-18', deliverOk: true, deliverReason: null, failedPhases: [], wakeStatus: 'done', wakeError: null, missed: ['2026-10-19'] }, NOW);
    expect(c.status).not.toBe('green');
    expect(c.detail).toMatch(/MISSED for 2026-10-19/);
  });
});

describe('steps = the higher source', () => {
  const ts = (iso: string) => ({ toMillis: () => Date.parse(iso) });
  it('phone higher than the ring wins, even if older', () =>
    expect(stepsWinner({ ultrahuman_daily: { value: 4577, asOf: ts('2026-10-19T23:00:00Z') }, android_bridge: { value: 11200, asOf: ts('2026-10-19T20:00:00Z') } })).toEqual({ source: 'android_bridge', value: 11200 }));
  it('ties go to the fresher; no sources → 0', () => {
    expect(stepsWinner({ a: { value: 100, asOf: ts('2026-10-19T01:00:00Z') }, b: { value: 100, asOf: ts('2026-10-19T02:00:00Z') } }).source).toBe('b');
    expect(stepsWinner({})).toEqual({ source: null, value: 0 });
  });
});

import { rollupComponent } from '../src/swarm/health-components';
describe('daily rollups: the nightly run must land', () => {
  const x = { yesterday: '2026-10-21', dayBefore: '2026-10-20' };
  it('both days → green; yesterday missing → yellow; the day before missing → red', () => {
    expect(rollupComponent({ ...x, haveYesterday: true, haveDayBefore: true }, NOW).status).toBe('green');
    expect(rollupComponent({ ...x, haveYesterday: false, haveDayBefore: true }, NOW).status).toBe('yellow');
    expect(rollupComponent({ ...x, haveYesterday: false, haveDayBefore: false }, NOW).status).toBe('red');
  });
  it('a new installation is not missing the days before it existed', () => {
    const on = (since: string, haveYesterday: boolean) => rollupComponent({ ...x, haveYesterday, haveDayBefore: false, since }, NOW);
    expect(on('2026-10-22', false)).toMatchObject({ status: 'green', detail: 'Daily rollups: the first one runs tonight' });
    expect(on('2026-10-21', true).status).toBe('green');
    expect(on('2026-10-21', false)).toMatchObject({ status: 'yellow', detail: expect.not.stringContaining('2026-10-20') });
    expect(on('2026-10-20', true).status).toBe('red');
  });
});
