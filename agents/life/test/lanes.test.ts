import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { laneFor, shouldDispatchLong, longRetryAction, wakeItemId, LONG_MAX_ATTEMPTS, LANE_TIMEOUT_S } from '../src/brain/lanes';

const src = (f: string) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');

describe('laneFor', () => {
  it('the wake goes to the long lane', () => expect(laneFor({ payload: { event: 'wake_detected' } })).toBe('long'));
  it('signal fires, location stops, research findings go fast', () => {
    expect(laneFor({ payload: { signalId: 'weather' } })).toBe('fast');
    expect(laneFor({ payload: { kind: 'location-stop' } })).toBe('fast');
    expect(laneFor({ payload: { event: 'research_finding' } })).toBe('fast');
  });
  it('a pre-lane item with no payload is fast', () => expect(laneFor({})).toBe('fast'));
  it('an explicit lane wins', () => expect(laneFor({ lane: 'long', payload: {} })).toBe('long'));
});

describe('shouldDispatchLong — the write IS the dispatch', () => {
  const q = { lane: 'long', status: 'queued' };
  it('a new queued long item dispatches', () => expect(shouldDispatchLong(null, q)).toBe(true));
  it('a retry (failed → queued) dispatches', () => expect(shouldDispatchLong({ ...q, status: 'failed' }, q)).toBe(true));
  it('claiming it (queued → running) does not re-dispatch', () => expect(shouldDispatchLong(q, { ...q, status: 'running' })).toBe(false));
  it('a queued → queued rewrite does not double-dispatch', () => expect(shouldDispatchLong(q, q)).toBe(false));
  it('fast items never dispatch the long worker', () => expect(shouldDispatchLong(null, { lane: 'fast', status: 'queued' })).toBe(false));
  it('a delete does nothing', () => expect(shouldDispatchLong(q, null)).toBe(false));
});

describe('longRetryAction — retries, not pass/fail', () => {
  const now = 1_000_000;
  it('failed with attempts left → requeue', () => expect(longRetryAction({ status: 'failed', attempts: 1 }, now)).toBe('requeue'));
  it('failed with attempts spent → stays failed (loud)', () => expect(longRetryAction({ status: 'failed', attempts: LONG_MAX_ATTEMPTS }, now)).toBe('leave'));
  it('running past its lease (worker died) → requeue', () => expect(longRetryAction({ status: 'running', attempts: 1, leaseUntilMs: now - 1 }, now)).toBe('requeue'));
  it('running past its lease on the last attempt → give up', () => expect(longRetryAction({ status: 'running', attempts: LONG_MAX_ATTEMPTS, leaseUntilMs: now - 1 }, now)).toBe('give-up'));
  it('running inside its lease → leave', () => expect(longRetryAction({ status: 'running', attempts: 1, leaseUntilMs: now + 1 }, now)).toBe('leave'));
  it('done / queued → leave', () => {
    expect(longRetryAction({ status: 'done', attempts: 1 }, now)).toBe('leave');
    expect(longRetryAction({ status: 'queued', attempts: 0 }, now)).toBe('leave');
  });
});

describe('wiring guards', () => {
  const index = src('index.ts');
  const tick = index.slice(index.indexOf('export const scheduledBrainTick'));
  it('the 2-min schedule no longer composes the brief or summaries (retry + expiry only)', () => {
    expect(tick).not.toMatch(/advanceMorningBrief|advanceSummaries/);
    expect(tick).toMatch(/sweepLongLane/);
    expect(tick).toMatch(/ensureWakeItem/);
  });
  it('the long lane runs the brief (the v3 pipeline), then the summaries', () => {
    const ll = src('brain/long-lane.ts');
    expect(ll.indexOf('await runBriefPipeline(')).toBeGreaterThan(0);
    expect(ll.indexOf('advanceSummaries()')).toBeGreaterThan(ll.indexOf('await runBriefPipeline('));
  });
  it('the old composer is not a fallback on the long lane', () => expect(src('brain/long-lane.ts')).not.toMatch(/import .*advanceMorningBrief/));
  it('one wake item per night: wake.ts and the safety net write the same fixed id', () => {
    expect(wakeItemId('2026-10-12')).toBe('wake-2026-10-12');
    expect(src('signals/wake.ts')).toMatch(/docId: wakeItemId\(sessionDate\)/);
    expect(src('brain/long-lane.ts')).toMatch(/docId: wakeItemId\(date\)/);
  });
  it('the lanes are Firestore triggers on tick_queue, not new schedules', () => {
    expect(index).toMatch(/tickQueueFast = onDocumentCreated\(/);
    expect(index).toMatch(/tickQueueLong = onDocumentWritten\(/);
    expect(src('brain/lanes.ts')).not.toMatch(/onSchedule|scheduledJob/);
    expect(src('brain/long-lane.ts')).not.toMatch(/onSchedule|scheduledJob/);
  });
  it('the long lane has the 9-minute budget', () => expect(LANE_TIMEOUT_S.long).toBe(540));
});
