import { describe, expect, it, vi } from 'vitest';
import { applyRunningPointer, applyStartReceipt, loadTestSession } from '../src/lib/alarmTestSession';
import type { AlarmTestReceipt } from '../src/store/alarm';

vi.mock('../src/store/alarm', () => ({ testAlarm: vi.fn(), watchAlarmTest: vi.fn() }));

const running: AlarmTestReceipt = { ok: true, sessionId: 'first', phase: 'running', ringAt: 30_000 };

describe('alarm test session receipts', () => {
  it('starts playback only on a confirmed running receipt', () => {
    const starting = { sessionId: 'first', phase: 'starting' } as const;
    expect(applyStartReceipt(starting, running)).toEqual({ ...starting, phase: 'running', ringAt: 30_000 });
    expect(applyStartReceipt(starting, { ...running, phase: 'cancelled' })).toEqual({ ...starting, phase: 'ending' });
    expect(applyStartReceipt(starting, { ...running, phase: 'capturing' })).toEqual({ ...starting, phase: 'ending' });
  });

  it('reloads the original ID for cleanup and ignores a late start response after end', () => {
    const storage = { getItem: () => JSON.stringify({ sessionId: 'first' }) };
    const restored = loadTestSession(storage, 'owner-test');
    expect(restored).toEqual({ sessionId: 'first', phase: 'ending' });
    expect(applyStartReceipt(restored, running)).toBeNull();
    expect(applyStartReceipt({ sessionId: 'second', phase: 'starting' }, running)).toBeNull();
  });

  it('plays the sunrise as soon as the server says the session is running, before the start call returns', () => {
    const starting = { sessionId: 'first', phase: 'starting' } as const;
    expect(applyRunningPointer(starting, { sessionId: 'first', phase: 'running', ringAt: 30_000 }))
      .toEqual({ ...starting, phase: 'running', ringAt: 30_000 });
    expect(applyRunningPointer(starting, { sessionId: 'first' })).toBeNull(); // still capturing
    expect(applyRunningPointer(starting, { sessionId: 'other', phase: 'running', ringAt: 1 })).toBeNull();
    const playing = { sessionId: 'first', phase: 'running', ringAt: 30_000 } as const;
    expect(applyStartReceipt(playing, running)).toBeNull();
    expect(applyStartReceipt(playing, { ...running, phase: 'cancelled' })).toEqual({ ...playing, phase: 'ending' });
  });
});
