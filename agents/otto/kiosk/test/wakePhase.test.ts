import { describe, it, expect } from 'vitest';
import { sunriseLevel, wakePhase } from '../src/lib/wakePhase';
import type { AlarmView } from '../src/store/alarm';

const MIN = 60_000;
const RING = Date.parse('2026-11-16T12:30:00Z');
const view = (over: Partial<AlarmView> = {}): AlarmView => ({
  config: { schoolTime: '07:30', oneOffs: {}, wakeTrack: 'mouse-business', volume: 70 },
  cap: '07:40',
  plan: { date: '2026-11-16', occurrenceId: 'original', reason: 'school', time: '07:30', sunriseAt: RING - 10 * MIN, ringAt: RING, stopAt: RING + 15 * MIN },
  snoozeUntil: null,
  up: false,
  tomorrow: { date: '2026-11-17', school: 'school' },
  ...over,
});

describe('wake phase on the kiosk (mirror of the server rules)', () => {
  it('idle → sunrise → ringing → done', () => {
    expect(wakePhase(view(), null, RING - 11 * MIN).phase).toBe('idle');
    expect(wakePhase(view(), null, RING - 5 * MIN)).toMatchObject({ phase: 'sunrise', progress: 0.5 });
    expect(wakePhase(view(), null, RING).phase).toBe('ringing');
    expect(wakePhase(view(), null, RING + 15 * MIN).phase).toBe('done');
  });
  it('no plan (no school / delayed opening) → never rings', () => {
    expect(wakePhase(view({ plan: null }), null, RING).phase).toBe('idle');
    expect(wakePhase(null, null, RING).phase).toBe('idle');
  });
  it('a local snooze works offline and pushes the auto-stop out', () => {
    const local = { occurrenceId: 'original', snoozeUntil: RING + 10 * MIN };
    expect(wakePhase(view(), local, RING + 2 * MIN).phase).toBe('snoozed');
    expect(wakePhase(view(), local, RING + 10 * MIN).phase).toBe('ringing');
    expect(wakePhase(view(), local, RING + 20 * MIN).phase).toBe('ringing');
    expect(wakePhase(view(), local, RING + 25 * MIN).phase).toBe('done');
  });
  it("I'M UP from either side ends it; a replaced occurrence's taps don't count", () => {
    expect(wakePhase(view({ up: true }), null, RING).phase).toBe('done');
    expect(wakePhase(view(), { occurrenceId: 'original', up: true }, RING).phase).toBe('done');
    expect(wakePhase(view(), { occurrenceId: 'replacement-same-day', up: true }, RING).phase).toBe('ringing');
  });
  it('the sunrise bed starts as a whisper and rises', () => {
    expect(sunriseLevel(0, 70)).toBeLessThan(0.07);
    expect(sunriseLevel(1, 70)).toBeGreaterThan(sunriseLevel(0.5, 70));
    expect(sunriseLevel(1, 70)).toBeLessThan(0.7);
  });
});
