import { describe, expect, it } from 'vitest';
import { alarmTapPayload, effectiveAlarmTaps, loadAlarmTaps, localAlarmTaps, makeAlarmTap, mergeAlarmTaps, retryableAlarmTap, saveAlarmTaps, tapOccurrence } from '../src/lib/alarmTaps';
import { wakePhase } from '../src/lib/wakePhase';
import type { AlarmView } from '../src/store/alarm';

const MIN = 60_000;
const ringAt = Date.parse('2026-11-20T12:30:00Z');
const actedAt = ringAt + 12_345;
const occurrenceId = 'original-schedule';
const view: AlarmView = {
  config: { schoolTime: '07:30', oneOffs: {}, wakeTrack: '', volume: 70 },
  cap: '07:40',
  plan: { date: '2026-11-20', occurrenceId, reason: 'school', time: '07:30', sunriseAt: ringAt - 10 * MIN,
    ringAt, stopAt: ringAt + 15 * MIN },
  snoozeUntil: null,
  up: false,
  tomorrow: { date: '2026-11-21', school: 'no-school' },
};

describe('durable alarm taps', () => {
  it.each(['up', 'snooze'] as const)('restores an offline %s on reload and retries the original payload after an ambiguous response', (action) => {
    const underlying = new Map<string, string>();
    const storage = { getItem: (key: string) => underlying.get(key) ?? null, setItem: (key: string, value: string) => underlying.set(key, value) };
    const tap = makeAlarmTap(view, [], action, actedAt, 'original-operation')!;
    saveAlarmTaps(storage, 'first-user', [tap]);
    expect(loadAlarmTaps(storage, 'second-user')).toEqual([]);
    const reloaded = loadAlarmTaps(storage, 'first-user');
    expect(wakePhase(view, localAlarmTaps(reloaded, occurrenceId), actedAt + MIN)).toMatchObject({
      phase: action === 'up' ? 'done' : 'snoozed',
      snoozeUntil: action === 'up' ? null : actedAt + 9 * MIN,
    });
    expect(alarmTapPayload(retryableAlarmTap(reloaded, occurrenceId, actedAt + 2 * MIN)!)).toEqual({
      operationId: 'original-operation', occurrenceId, action, actedAt,
    });
    saveAlarmTaps(storage, 'first-user', [{ ...tap, outcome: 'accepted' }]);
    expect(retryableAlarmTap(loadAlarmTaps(storage, 'first-user'), occurrenceId, actedAt + 3 * MIN)).toBeUndefined();
  });

  it('never replays an expired tap or applies it to a replacement plan on the same date', () => {
    const tap = makeAlarmTap(view, [], 'snooze', actedAt, 'original-operation')!;
    const replacement = { ...view, plan: { ...view.plan!, occurrenceId: 'replacement' } };
    expect(retryableAlarmTap([tap], occurrenceId, actedAt + 9 * MIN)).toBeUndefined();
    expect(retryableAlarmTap([tap], replacement.plan.occurrenceId, actedAt)).toBeUndefined();
    expect(wakePhase(replacement, localAlarmTaps([tap], occurrenceId), actedAt).phase).toBe('ringing');
  });

  it('allows Up during sunrise while Snooze still requires a ring', () => {
    const sunrise = ringAt - 2 * MIN;
    const up = makeAlarmTap(view, [], 'up', sunrise, 'sunrise-up')!;
    expect(alarmTapPayload(up)).toEqual({ occurrenceId, action: 'up', actedAt: sunrise, operationId: 'sunrise-up' });
    expect(wakePhase(view, localAlarmTaps([up], occurrenceId), sunrise).phase).toBe('done');
    expect(makeAlarmTap(view, [], 'snooze', sunrise, 'sunrise-snooze')).toBeNull();
  });

  it('replays Up ahead of a superseded Snooze without rewriting either original payload', () => {
    const snooze = makeAlarmTap(view, [], 'snooze', actedAt, 'old-snooze')!;
    const up = makeAlarmTap(view, [snooze], 'up', actedAt + MIN, 'latest-up')!;
    expect(alarmTapPayload(retryableAlarmTap([snooze, up], occurrenceId, actedAt + 2 * MIN)!)).toEqual({
      occurrenceId, action: 'up', actedAt: actedAt + MIN, operationId: 'latest-up',
    });
    expect(alarmTapPayload(snooze)).toEqual({ occurrenceId, action: 'snooze', actedAt, operationId: 'old-snooze' });
    const accepted = { ...up, outcome: 'accepted' } as const;
    expect(effectiveAlarmTaps([snooze, accepted], occurrenceId)).toEqual([accepted]);
    expect(retryableAlarmTap([snooze, accepted], occurrenceId, actedAt + 2 * MIN)).toBeUndefined();
  });

  it('applies a tap locally for a cached plan with no server occurrence, and never sends it', () => {
    const legacy: AlarmView = { ...view, plan: { ...view.plan!, occurrenceId: undefined } };
    const key = tapOccurrence(legacy.plan);
    expect(key).toBe(`local:2026-11-20:${ringAt}`);
    const tap = makeAlarmTap(legacy, [], 'up', actedAt, 'memory-only')!;
    expect(tap.occurrenceId).toBe(key);
    expect(wakePhase(legacy, localAlarmTaps([tap], key), actedAt + MIN).phase).toBe('done');
    expect(retryableAlarmTap([tap], undefined, actedAt + MIN)).toBeUndefined();
  });

  it('merges memory-only taps with saved ones without doubling', () => {
    const tap = makeAlarmTap(view, [], 'snooze', actedAt, 'one')!;
    expect(mergeAlarmTaps([tap], [tap, { ...tap, operationId: 'two' }]).map((t) => t.operationId)).toEqual(['one', 'two']);
  });
});
