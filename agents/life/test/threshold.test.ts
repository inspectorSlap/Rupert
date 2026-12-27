import { describe, it, expect } from 'vitest';
import { admin } from '../src/firestore/admin';
import { runThresholdEngine } from '../src/signals/threshold';
import type { ThresholdRule, ThresholdState } from '../src/scripts/types';

const Ts = admin.firestore.Timestamp;
const NOW = new Date('2026-09-15T12:00:00Z');
const nowMs = NOW.getTime();
const minsFromNow = (m: number) => Ts.fromMillis(nowMs + m * 60_000);

const rule = (over: Partial<ThresholdRule> = {}): ThresholdRule => ({
  id: 'r1',
  label: 'Test rule',
  dataPoint: 'x',
  fireWhen: '>',
  fireValue: 10,
  clearWhen: '<',
  clearValue: 5,
  severity: 'warning',
  sustainMinutes: 0,
  cooldownMinutes: 120,
  ...over,
});

const state = (over: Partial<ThresholdState> = {}): ThresholdState => ({
  state: 'armed',
  enteredAt: Ts.fromDate(NOW),
  lastValue: null,
  ...over,
});

const run = (
  result: Record<string, any>,
  r: ThresholdRule,
  current: Record<string, ThresholdState> = {},
  scriptCd?: number,
  eventDriven = false,
) => runThresholdEngine(result, [r], current, scriptCd, eventDriven, NOW);

describe('sustain → queue', () => {
  it('armed + condition true + sustain 0 → fires immediately, state → firing', () => {
    const { fired, nextState } = run({ x: 20 }, rule({ sustainMinutes: 0 }));
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
    expect(nextState.r1.state).toBe('firing');
  });

  it("sustain '0' as a STRING still fires immediately (2026-09-08 numeric hardening)", () => {
    const { fired, nextState } = run({ x: 20 }, rule({ sustainMinutes: '0' as unknown as number }));
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
    expect(nextState.r1.state).toBe('firing');
  });

  it('armed + condition true + sustain 30 → sustaining, does NOT fire yet', () => {
    const { fired, nextState } = run({ x: 20 }, rule({ sustainMinutes: 30 }));
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('sustaining');
    expect(nextState.r1.sustainingSince).toBeDefined();
  });

  it('sustaining long enough (elapsed ≥ sustain) → fires', () => {
    const current = { r1: state({ state: 'sustaining', lastValue: 20, sustainingSince: minsFromNow(-31) }) };
    const { fired, nextState } = run({ x: 20 }, rule({ sustainMinutes: 30 }), current);
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
    expect(nextState.r1.state).toBe('firing');
  });

  it('sustaining but condition clears before it elapses → resets to armed, no fire', () => {
    const current = { r1: state({ state: 'sustaining', lastValue: 20, sustainingSince: minsFromNow(-5) }) };
    const { fired, nextState } = run({ x: 2 }, rule({ sustainMinutes: 30 }), current);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
    expect(nextState.r1.sustainingSince).toBeUndefined();
  });
});

describe('clear → ends the count (firing → cooling with the right cooldown)', () => {
  it('firing + clear → cooling, cooldownUntil = now + rule.cooldownMinutes', () => {
    const current = { r1: state({ state: 'firing', lastValue: 20 }) };
    const { fired, nextState } = run({ x: 2 }, rule({ cooldownMinutes: 120 }), current);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('cooling');
    expect(nextState.r1.cooldownUntil?.toMillis()).toBe(nowMs + 120 * 60_000);
  });

  it('rule.cooldownMinutes omitted → falls back to the script default', () => {
    const current = { r1: state({ state: 'firing', lastValue: 20 }) };
    const { nextState } = run({ x: 2 }, rule({ cooldownMinutes: undefined as unknown as number }), current, 90);
    expect(nextState.r1.cooldownUntil?.toMillis()).toBe(nowMs + 90 * 60_000);
  });

  it('both cooldowns omitted → safe 60-min floor (never NaN)', () => {
    const current = { r1: state({ state: 'firing', lastValue: 20 }) };
    const { nextState } = run({ x: 2 }, rule({ cooldownMinutes: undefined as unknown as number }), current, undefined);
    expect(nextState.r1.cooldownUntil?.toMillis()).toBe(nowMs + 60 * 60_000);
  });

  it('firing + condition still true → stays firing, no re-fire', () => {
    const current = { r1: state({ state: 'firing', lastValue: 20 }) };
    const { fired, nextState } = run({ x: 20 }, rule(), current);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('firing');
  });
});

describe('cooldown → wait', () => {
  it('cooling + condition true again but BEFORE deadline → suppressed (no fire, stays cooling)', () => {
    const current = { r1: state({ state: 'cooling', lastValue: 20, cooldownUntil: minsFromNow(30) }) };
    const { fired, nextState } = run({ x: 20 }, rule(), current);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('cooling');
  });

  it('cooling + deadline reached → re-arms (clears cooldownUntil)', () => {
    const current = { r1: state({ state: 'cooling', lastValue: 2, cooldownUntil: minsFromNow(-1) }) };
    const { nextState } = run({ x: 2 }, rule(), current);
    expect(nextState.r1.state).toBe('armed');
    expect(nextState.r1.cooldownUntil).toBeUndefined();
  });
});

describe('absence HOLDS state (2026-09-08 sub-cooldown-refire fix)', () => {
  it('an absent dataPoint carries the prior state forward untouched — cooldownUntil intact', () => {
    const cooldownUntil = minsFromNow(30);
    const current = { r1: state({ state: 'cooling', lastValue: 20, cooldownUntil }) };
    const { fired, nextState } = run({}, rule(), current); // x is ABSENT from the poll result
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('cooling');
    expect(nextState.r1.cooldownUntil?.toMillis()).toBe(cooldownUntil.toMillis());
  });

  it('absence never triggers a fire even from armed with a would-be-true prior value', () => {
    const current = { r1: state({ state: 'armed', lastValue: 20 }) };
    const { fired, nextState } = run({}, rule(), current);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });
});

describe('event-driven signals (not governed by sustain/cooldown)', () => {
  it('fires on every crossing and holds NO cooldown', () => {
    const { fired, nextState } = run({ x: 20 }, rule(), {}, undefined, true);
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
    expect(nextState.r1.state).toBe('firing');
    expect(nextState.r1.cooldownUntil).toBeUndefined();
  });

  it('event-driven with condition false → armed, no fire', () => {
    const { fired, nextState } = run({ x: 2 }, rule(), {}, undefined, true);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });
});

describe('condition evaluation', () => {
  it('a null value is not information → never fires', () => {
    const { fired, nextState } = run({ x: null }, rule({ sustainMinutes: 0 }));
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });

  it('loose == matches a boolean fireValue', () => {
    const { fired } = run(
      { x: true },
      rule({ fireWhen: '==', fireValue: true, clearWhen: '!=', clearValue: true, sustainMinutes: 0 }),
    );
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
  });
});

describe('W5 corroboration guard', () => {
  const guarded = (over: Partial<ThresholdRule> = {}) =>
    rule({ dataPoint: 'pop', fireValue: 0.7, clearWhen: '<', clearValue: 0.5,
           guardDataPoint: 'mm', guardWhen: '>=', guardValue: 0.5, sustainMinutes: 0, ...over });

  it('main condition AND guard both hold → fires', () => {
    const { fired, nextState } = run({ pop: 0.9, mm: 1.2 }, guarded());
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
    expect(nextState.r1.state).toBe('firing');
  });

  it('main condition true but guard fails (high pop, ~0 mm) → does NOT fire, stays armed', () => {
    const { fired, nextState } = run({ pop: 1.0, mm: 0 }, guarded());
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });

  it('guard dataPoint absent → cannot corroborate → does NOT fire (fail toward silence)', () => {
    const { fired, nextState } = run({ pop: 0.95 }, guarded());
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });

  it('guardWhen omitted defaults to >= ', () => {
    const { fired } = run({ pop: 0.9, mm: 0.5 }, guarded({ guardWhen: undefined }));
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
  });

  it('no guard configured → unchanged (fires on the main condition alone)', () => {
    const { fired } = run({ pop: 0.9 }, rule({ dataPoint: 'pop', fireValue: 0.7, clearValue: 0.5 }));
    expect(fired.map((f) => f.ruleId)).toEqual(['r1']);
  });

  it('event-driven: main true but guard fails → no fire', () => {
    const { fired, nextState } = run({ pop: 1.0, mm: 0 }, guarded(), {}, undefined, true);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });

  it('sustaining: guard drops before sustain elapses → resets to armed, no fire', () => {
    const current = { r1: state({ state: 'sustaining', sustainingSince: minsFromNow(-60) }) };
    const { fired, nextState } = run({ pop: 0.9, mm: 0 }, guarded({ sustainMinutes: 30 }), current);
    expect(fired).toHaveLength(0);
    expect(nextState.r1.state).toBe('armed');
  });
});
