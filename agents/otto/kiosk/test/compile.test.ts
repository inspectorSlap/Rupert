import { describe, it, expect } from 'vitest';
import { compileDay } from '../src/lib/scheduleV2/compile';
import type { Baseline, Fixture, FrameId } from '../src/lib/scheduleV2/types';

// Minimal baseline: every weekday uses a bare 'open' frame (no anchors/blocks), so a test
// can drop in a single fixture and inspect its emitted phase.
const frame = (id: FrameId) => ({ id, wake: '07:00', sleep: '21:00', anchors: [], blocks: [] });
const baseline: Baseline = {
  frames: { school: frame('school'), open: frame('open'), friday: frame('friday'), sunday: frame('sunday') },
  dayFrame: { '0': 'open', '1': 'open', '2': 'open', '3': 'open', '4': 'open', '5': 'open', '6': 'open' },
};
const swimming: Fixture = {
  id: 'swimming-tue', label: 'Swimming', kind: 'sport', tag: 'activity',
  duration: 60, recur: { days: [2] }, at: '17:00', makeup: { day: 6, at: '12:00' },
};
const TUE = new Date(2026, 10, 10); // 2026-11-10 is a Tuesday
const state = { date: '2026-11-10', done: [], choices: {} };

describe('compileDay — makeup → canMakeup (kiosk mirror of the functions compiler)', () => {
  it('emits canMakeup on a once-weekly class that has a makeup day', () => {
    // Regression guard: the kiosk recompiles on-device (engine v2), so if its compiler
    // drops `makeup` the "skip → Saturday" button silently dies on the real wall.
    const { phases } = compileDay(baseline, [swimming], [], [], state, TUE);
    expect(phases.find((p) => p.id === 'swimming-tue')?.canMakeup).toBe(true);
  });

  it('omits canMakeup for an ordinary fixture (no makeup day)', () => {
    const soccer: Fixture = { ...swimming, id: 'soccer', label: 'Soccer', makeup: undefined };
    const { phases } = compileDay(baseline, [soccer], [], [], state, TUE);
    expect(phases.find((p) => p.id === 'soccer')?.canMakeup).toBeUndefined();
  });
});
