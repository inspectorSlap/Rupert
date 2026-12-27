import { describe, expect, it } from 'vitest';
import { compileDay, dateKey } from '../src/lib/scheduleV2/compile';
import { validateScheduleSource } from '../src/lib/scheduleV2/validation';
import { compileDay as compileKiosk } from '../../kiosk/src/lib/scheduleV2/compile';
import { sampleBaseline } from '../src/lib/scheduleV2/seedData';
import type { Anchor, Block, DayState, Fixture, Frame } from '../src/lib/scheduleV2/types';

const DATE = new Date(2026, 8, 22);
const dayState: DayState = { date: dateKey(DATE), done: [], choices: {} };
const school: Anchor = { id: 'school', label: 'School', tag: 'school', role: 'block', at: '08:30', end: '15:00' };
const practice: Fixture = {
  id: 'practice', label: 'Practice', tag: 'sport', kind: 'sport', duration: 60, recur: { days: [2] },
  at: '18:00', prep: { travelBuffer: 15 }, bump: { before: ['practice-prep'] },
};

const block = (id: string, duration: number, place: Block['place'], config: Partial<Block> = {}): Block => ({
  id, label: id, tag: id, kind: 'evening', move: 'bumpable', duration, place, ...config,
});

function run(blocks: Block[], anchors: Anchor[] = [], fixtures: Fixture[] = [], state: DayState = dayState) {
  const frame: Frame = { id: 'open', wake: '07:00', sleep: '21:00', anchors, blocks };
  const baseline = { ...sampleBaseline, frames: { ...sampleBaseline.frames, open: frame }, dayFrame: { '2': 'open' as const } };
  const a = compileDay(baseline, fixtures, [], [], state, DATE);
  const b = compileKiosk(baseline, fixtures, [], [], state, DATE);
  expect(b.flags).toEqual(a.flags);
  expect(b.phases.map(({ accent, ...phase }) => {
    expect(accent).toBeTruthy();
    return phase;
  })).toEqual(a.phases);
  return { phases: Object.fromEntries(a.phases.map((phase) => [phase.id, phase])), flags: a.flags };
}

describe('shared schedule compiler constraints', () => {
  it('holds before-school deadlines and keeps an impossible preparation on the day, flagged', () => {
    const { phases, flags } = run([
      block('morning-task', 90, { afterWake: 0 }),
      block('prep', 45, { endBefore: 'school', gap: 15 }),
    ], [school]);
    expect(phases.school.start).toBe('08:30');
    // Never dropped: a bumpable block stays where it lands, and the flag says it broke its deadline.
    expect(phases.prep).toBeDefined();
    expect(flags).toEqual([{ code: 'infeasible', message: expect.stringContaining('prep') }]);
  });

  it('honors fixed end-before gaps and compresses a crowded pre-practice activity before travel', () => {
    const { phases, flags } = run([
      block('check-gear', 15, { endBefore: 'midday', gap: 10 }),
      block('midday', 30, { at: '13:00' }),
      block('practice-prep', 45, { window: ['17:20', '18:00'] }, { move: 'compressible', minDuration: 20 }),
    ], [], [practice]);
    expect(flags).toEqual([]);
    expect(phases['check-gear'].end <= '12:50').toBe(true);
    expect(phases['practice-prep']).toMatchObject({ start: '17:20', end: '17:40' });
    expect(phases.practice.start).toBe('18:00');
  });

  it('handles flexible predecessors, gaps and both flexible window references', () => {
    const { phases, flags } = run([
      block('reading', 20, { window: ['family-meal', 'bed'] }),
      block('cleanup', 15, { after: 'family-meal', gap: 15 }, { order: { before: ['reading'] } }),
      block('dinner', 30, { prefer: '18:00' }, { tag: 'family-meal' }),
      block('bed', 30, { prefer: '19:30' }, { order: { after: ['reading'] } }),
    ]);
    expect(flags).toEqual([]);
    expect(phases.dinner).toMatchObject({ start: '18:00', end: '18:30' });
    expect(phases.cleanup.start).toBe('18:45');
    expect(phases.reading).toMatchObject({ start: '19:00', end: '19:20' });
    expect(phases.bed.start).toBe('19:30');
  });

  it('keeps an end-before gap when the target is a flexible block', () => {
    const { phases, flags } = run([
      block('target', 20, { prefer: '08:00' }),
      block('preparation', 45, { endBefore: 'target', gap: 30 }),
    ]);
    expect(flags).toEqual([]);
    expect(phases.preparation.end).toBe('07:45');
    expect(phases.target.start).toBe('08:15');
  });

  it('checks the upper window after collision pushing', () => {
    const { phases, flags } = run([
      block('wall', 120, { at: '07:45' }),
      block('windowed', 20, { window: ['08:00', '09:00'] }),
    ]);
    expect(phases.windowed).toMatchObject({ start: '09:45' });
    expect(flags).toContainEqual({ code: 'infeasible', message: expect.stringContaining('windowed') });
  });

  it('reports cycles, missing and ambiguous names, contradictory bounds, and incompatible fixed order', () => {
    const { phases, flags } = run([
      block('a', 20, { after: 'b' }),
      block('b', 20, { after: 'a' }),
      block('unresolved', 20, { after: 'unknown' }),
      block('summit', 20, { window: ['15:00', '08:00'] }),
      block('breakfast', 20, { prefer: '09:00' }, { tag: 'meal' }),
      block('dinner', 20, { prefer: '18:00' }, { tag: 'meal' }),
      block('ambiguous-meal', 20, { after: 'meal' }),
      block('fixed-first', 20, { at: '10:00' }, { order: { after: ['fixed-last'] } }),
      block('fixed-last', 20, { at: '11:00' }),
    ]);
    // Broken references are flagged; the bumpable blocks are kept, placed without those rules.
    for (const id of ['a', 'b', 'unresolved', 'ambiguous-meal', 'summit']) expect(phases[id]).toBeDefined();
    expect(phases['fixed-first'].start).toBe('10:00');
    expect(flags.map((flag) => flag.message)).toEqual(expect.arrayContaining([
      expect.stringMatching(/Cyclic.*a.*b/), expect.stringContaining('missing reference "unknown"'),
      expect.stringContaining('summit'), expect.stringContaining('ambiguous reference "meal"'),
      expect.stringContaining('fixed times conflict'),
    ]));
  });

  it('releases constraints on a finished phase while preserving canonical order of unrelated phases', () => {
    const { phases, flags } = run([
      block('finished', 45, { prefer: '18:00' }),
      block('first', 20, { after: 'finished' }),
      block('second', 20, { afterWake: 0 }),
    ], [], [], { ...dayState, done: ['finished'] });
    expect(flags).toEqual([]);
    expect(Object.keys(phases)).toEqual(['first', 'second']);
    expect(phases.first.start).toBe('07:00');
    expect(phases.second.start).toBe('07:20');
  });

  it('ends wind-down blocks before an evening event that runs past lights-out, instead of moving them to the afternoon', () => {
    const frame = sampleBaseline.frames.school;
    const baseline = { ...sampleBaseline, frames: { ...sampleBaseline.frames, school: frame } };
    const monday = new Date(2026, 10, 23);
    const state: DayState = { date: dateKey(monday), done: [], choices: {} };
    const late = [{ id: 'concert', date: dateKey(monday), label: 'Concert', ops: [
      { op: 'insert' as const, block: { id: 'concert', label: 'Concert', kind: 'rec' as const, tag: 'activity', duration: 60, move: 'fixed' as const, place: { at: '20:15' } } },
    ] }];
    const { phases, flags } = compileDay(baseline, [], [], late, state, monday);
    const at = Object.fromEntries(phases.map((p) => [p.id, p]));
    expect(at['concert:concert']).toMatchObject({ start: '20:15', end: '21:15' });
    // Reading ends right at the event; wind-down can't fit before it and runs past lights-out, flagged.
    expect(at.reading).toMatchObject({ end: '20:15' });
    expect(at.winddown.start >= '21:15').toBe(true);
    expect(flags).toContainEqual(expect.objectContaining({ code: 'overflow' }));
    for (const id of ['reading', 'winddown']) expect(at[id].start >= '19:00').toBe(true);
  });

  it('never drops a fixed or bumpable block that cannot fit: it runs past lights-out with the overflow flag', () => {
    const { phases, flags } = run([
      block('evening', 600, { prefer: '12:00' }),
      block('late-chore', 60, { beforeSleep: 30 }),
      block('extra', 60, { beforeSleep: 30 }, { move: 'optional' }),
    ]);
    expect(phases['late-chore']).toBeDefined();
    expect(phases.extra).toBeUndefined();
    expect(flags).toContainEqual(expect.objectContaining({ code: 'overflow' }));
  });

  describe('references to a one-off\'s own inserted blocks', () => {
    const tuesday = new Date(2026, 8, 22);
    const frame: Frame = { id: 'open', wake: '07:00', sleep: '21:00', anchors: [], blocks: [] };
    const baseline = { ...sampleBaseline, frames: { ...sampleBaseline.frames, open: frame }, dayFrame: { ...sampleBaseline.dayFrame, '2': 'open' as const } };
    const drive = { id: 'drive', label: 'Drive', tag: 'travel', kind: 'rec', move: 'fixed', duration: 30, place: { at: '17:00' } } as Block;
    const game = { id: 'game', label: 'Game', tag: 'sport', kind: 'sport', move: 'bumpable', duration: 60, place: { after: 'drive' } } as Block;
    const trip = { id: 'trip', label: 'Trip', date: dateKey(tuesday), ops: [{ op: 'insert' as const, block: drive }, { op: 'insert' as const, block: game }] };
    const source = (oneoffs: unknown[]) => ({ tz: 'America/New_York', baseline, fixtures: [], occurrences: [], oneoffs });
    const state = (extra: Partial<DayState> = {}): DayState => ({ date: dateKey(tuesday), done: [], choices: {}, ...extra });

    it('resolve a raw ID inside the same one-off, in validation and in the compiler (reviewer repro)', () => {
      expect(() => validateScheduleSource(source([trip]))).not.toThrow();
      const { phases, flags } = compileDay(baseline, [], [], [trip], state(), tuesday);
      expect(flags).toEqual([]);
      expect(phases.map((p) => [p.id, p.start])).toEqual([['trip:drive', '17:00'], ['trip:game', '17:30']]);
    });

    it('need the scoped ID from another one-off', () => {
      const later = { id: 'later', label: 'Later', date: dateKey(tuesday), ops: [{ op: 'insert' as const, block: { ...game, id: 'dinner-out', place: { after: 'drive' } } as Block }] };
      expect(() => validateScheduleSource(source([trip, later]))).toThrow(/Invalid placement or ordering reference/);
      const scoped = { ...later, ops: [{ op: 'insert' as const, block: { ...game, id: 'dinner-out', place: { after: 'trip:drive' } } as Block }] };
      expect(() => validateScheduleSource(source([trip, scoped]))).not.toThrow();
      const { phases } = compileDay(baseline, [], [], [trip, scoped], state(), tuesday);
      expect(phases.find((p) => p.id === 'later:dinner-out')?.start).toBe('18:30');
    });

    it('still apply done, skip and cancel recorded under a raw inserted ID', () => {
      expect(compileDay(baseline, [], [], [trip], state({ done: ['game'] }), tuesday).phases.map((p) => p.id)).toEqual(['trip:drive']);
      expect(compileDay(baseline, [], [], [trip], state({ skipped: ['game'] }), tuesday).phases.map((p) => p.id)).toEqual(['trip:drive']);
      const cancel = { id: 'no-game', label: 'No game', date: dateKey(tuesday), ops: [{ op: 'cancel' as const, target: { id: 'game' } }] };
      expect(() => validateScheduleSource(source([trip, cancel]))).not.toThrow();
      expect(compileDay(baseline, [], [], [trip, cancel], state(), tuesday).phases.map((p) => p.id)).toEqual(['trip:drive']);
    });
  });

  it('keeps a bumpable successor of a dropped optional block, placed without it and flagged (reviewer repro)', () => {
    const { phases, flags } = run([
      block('a', 60, { window: ['08:00', '08:30'] }, { move: 'optional' }),
      block('b', 30, { after: 'a' }),
    ]);
    expect(phases.a).toBeUndefined();
    expect(phases.b).toBeDefined();
    expect(flags).toContainEqual({ code: 'infeasible', message: expect.stringContaining('placed without its predecessor "a"') });
  });
});
