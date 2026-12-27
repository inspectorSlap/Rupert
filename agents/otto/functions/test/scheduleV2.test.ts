import { describe, it, expect } from 'vitest';
import { compileDay, dateKey } from '../src/lib/scheduleV2/compile';
import { sampleBaseline } from '../src/lib/scheduleV2/seedData';
import { sampleFixtures } from './_fixtures';
import type { Block, DayState, Occurrence, OneOff } from '../src/lib/scheduleV2/types';
import type { Phase as OttoPhase } from '../src/lib/types';

const toMin = (s: string): number => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};
const byId = (phases: OttoPhase[]): Record<string, OttoPhase> => Object.fromEntries(phases.map((p) => [p.id, p]));

const TUE = new Date(2026, 8, 22);
const WED = new Date(2026, 8, 23);
const SUN = new Date(2026, 8, 27);
const FRI = new Date(2026, 8, 25);
const st = (d: Date, over: Partial<DayState> = {}): DayState => ({ date: dateKey(d), done: [], choices: {}, ...over });
const run = (occ: Occurrence[], one: OneOff[], s: DayState, d: Date) =>
  compileDay(sampleBaseline, sampleFixtures, occ, one, s, d);

describe('compileDay — weekday shape', () => {
  it('dates are the expected weekdays', () => {
    expect([TUE.getDay(), WED.getDay(), FRI.getDay(), SUN.getDay()]).toEqual([2, 3, 5, 0]);
  });

  it('A. a normal weekday: dinner 6pm, shower 7:15, HW before dinner, no flags', () => {
    const { phases, flags } = run([], [], st(TUE), TUE);
    const p = byId(phases);
    expect(flags).toEqual([]);
    expect([p.wakeup.start, p.breakfast.start]).toEqual(['07:00', '07:15']); // pinned morning
    expect([p.getready.start, p.getready.end]).toEqual(['07:45', '08:15']);
    expect([p.school.start, p.school.end]).toEqual(['08:15', '14:45']);
    expect(p.dinner.start).toBe('18:00');
    expect(p.shower.start).toBe('19:15');
    expect(toMin(p.hw.end)).toBeLessThanOrEqual(toMin(p.dinner.start)); // HW before dinner
    expect(p.hw.confirm).toBe(true);
    expect([p.reading.start, p.winddown.end]).toEqual(['20:00', '21:00']);
  });

  it('A2. selfDone marks the kid-completable blocks, and only those', () => {
    const p = byId(run([], [], st(TUE), TUE).phases);
    // "already did it" is offered on plain kid blocks…
    expect(p.shower.selfDone).toBe(true);
    expect(p.dinner.selfDone).toBe(true);
    expect(p.reading.selfDone).toBe(true);
    // …but never on the checklist block, the confirm-lock, or a wall (school).
    expect(p.getready.selfDone).toBeUndefined(); // has a get-ready checklist
    expect(p.hw.selfDone).toBeUndefined(); // confirm-lock (homework)
    expect(p.school.selfDone).toBeUndefined(); // a wall, not a block
  });

  it('A3. hard flags every wall; goal flags the waiting soft goals (not ambient beats)', () => {
    const p = byId(run([], [], st(TUE), TUE).phases);
    // walls are hard (happen at a fixed time; never "wait"); soft blocks never are
    expect(p.school.hard).toBe(true);
    expect(p.school.goal).toBeUndefined();
    expect(p.dinner.hard).toBeUndefined();
    expect(p.getready.hard).toBeUndefined();
    // waiting goals: a checklist, a confirm-lock, and movable blocks
    expect([p.getready.goal, p.hw.goal, p.dinner.goal, p.shower.goal, p.reading.goal]).toEqual([true, true, true, true, true]);
    // fixed ambient beats pass quietly — never a persisting goal
    expect(p.wakeup.goal).toBeUndefined();
    expect(p.breakfast.goal).toBeUndefined();
  });
});

describe('compileDay — fixtures & bump', () => {
  it('B. Wednesday auto-materializes the 6pm practice: dinner early, HW late', () => {
    const p = byId(run([], [], st(WED), WED).phases); // no occurrence needed — fixed-time fixture
    expect([p['soccer-practice'].start, p['soccer-practice'].end]).toEqual(['18:00', '19:30']);
    expect(p['soccer-practice'].hard).toBe(true); // a fixture is a hard wall
    expect(p['soccer-practice'].prepBuffer).toBe(15);
    expect(toMin(p.dinner.end)).toBeLessThanOrEqual(toMin('17:30')); // dinner before the get-ready window
    expect(p.shower.start).toBe('19:30'); // shower right after practice (aftercare)
    expect(toMin(p.shower.start)).toBeLessThan(toMin(p.hw.start)); // shower BEFORE homework (the Wed flip)
    expect(toMin(p.hw.start)).toBeGreaterThanOrEqual(toMin('19:30')); // HW still after practice
  });

  it('B2. flipping the ambiguity puts dinner AFTER practice', () => {
    const p = byId(run([], [], st(WED, { choices: { 'soccer-practice~dinner': 'before' } }), WED).phases);
    expect(toMin(p.dinner.start)).toBeGreaterThanOrEqual(toMin('19:30'));
  });

  it('E. Sunday has no school but a WEEKDAY bedtime (ready for Monday) — no HW, 9:00 lights-out', () => {
    const p = byId(run([], [], st(SUN), SUN).phases);
    expect(p['soccer-game']).toBeUndefined(); // no weekly game fixture (games come from the calendar)
    expect(p.school).toBeUndefined(); // no school on Sunday
    expect(p.hw).toBeUndefined(); // no homework
    expect([p.dinner.start, p.shower.start]).toEqual(['18:00', '19:15']);
    expect(p.winddown.end).toBe('21:00'); // weekday lights-out, not the 9:45 weekend one
  });

  it('E2. Friday is a school day with a RELAXED night — no homework, 9:45 bed', () => {
    const p = byId(run([], [], st(FRI), FRI).phases);
    expect([p.school.start, p.school.end]).toEqual(['08:15', '14:45']); // still a school day
    expect(p.getready.start).toBe('07:45'); // school morning
    expect(p.hw).toBeUndefined(); // NO homework on Friday night
    expect(p.shower.start).toBe('19:15');
    expect(p.winddown.end).toBe('21:45'); // later bed
  });
});

describe('compileDay — one-offs', () => {
  it('C. a holiday swaps to the open frame — no school, no get-ready, 9:45 lights-out', () => {
    const one: OneOff[] = [{ id: 'h', date: dateKey(TUE), label: 'Holiday', ops: [{ op: 'setFrame', frame: 'open' }] }];
    const p = byId(run([], one, st(TUE), TUE).phases);
    expect(p.school).toBeUndefined();
    expect(p.getready).toBeUndefined();
    expect(p.dinner.start).toBe('18:00');
    expect(p.winddown.end).toBe('21:45');
  });

  it('D. an early dinner out replaces dinner with a fixed 4pm block; HW follows it', () => {
    const early: Block = { id: 'early', label: 'Dinner out', kind: 'dinner', tag: 'meal', duration: 60, move: 'fixed', place: { at: '16:00' } };
    const one: OneOff[] = [{ id: 'g', date: dateKey(TUE), label: 'Dinner out', ops: [{ op: 'replace', target: { tag: 'meal' }, with: early }] }];
    const p = byId(run([], one, st(TUE), TUE).phases);
    expect(p.dinner).toBeUndefined();
    expect([p.early.start, p.early.end]).toEqual(['16:00', '17:00']);
    // HW's 4pm slot collides with the early dinner → its 'later' bias puts it after.
    expect(toMin(p.hw.start)).toBeGreaterThanOrEqual(toMin('17:00'));
  });

  it('F. a half day (10–1) slides get-ready later and opens the afternoon early', () => {
    const one: OneOff[] = [{ id: 'hd', date: dateKey(TUE), label: 'Half day', ops: [{ op: 'adjustSchool', start: '10:00', end: '13:00' }] }];
    const p = byId(run([], one, st(TUE), TUE).phases);
    expect([p.school.start, p.school.end]).toEqual(['10:00', '13:00']);
    expect(p.getready.end).toBe('08:15'); // morning is pinned (7:45–8:15), independent of the late start
    expect(toMin(p.hw.start)).toBeGreaterThanOrEqual(toMin('13:00')); // afternoon flows after the early release
  });
});

describe('compileDay — bump bias & overflow', () => {
  it('H. a generic evening event bumps dinner EARLIER (its default bias), no false overflow', () => {
    // Exactly the field case: drop a plain 6pm event (no bump rules) onto a weekday.
    const evt: Block = { id: 'club', label: 'Chess club', kind: 'rec', tag: 'activity', duration: 90, move: 'fixed', place: { at: '18:00' } };
    const one: OneOff[] = [{ id: 'c', date: dateKey(TUE), label: 'Club', ops: [{ op: 'insert', block: evt }] }];
    const { phases, flags } = run([], one, st(TUE), TUE);
    const p = byId(phases);
    expect(toMin(p.dinner.end)).toBeLessThanOrEqual(toMin('18:00')); // dinner slid before the event
    expect(toMin(p.shower.start)).toBeGreaterThanOrEqual(toMin('19:30')); // shower after it
    expect(flags).toEqual([]); // 3–9pm is plenty — no "too much scheduled"
  });

  it('H2. a mistyped one-off time is ignored (flagged), not allowed to corrupt the day', () => {
    const bad: Block = { id: 'oops', label: 'Oops', kind: 'rec', tag: 'activity', duration: 60, move: 'fixed', place: { at: 'Practice' } };
    const one: OneOff[] = [{ id: 'b', date: dateKey(TUE), label: 'Oops', ops: [{ op: 'insert', block: bad }] }];
    const { phases, flags } = run([], one, st(TUE), TUE);
    const p = byId(phases);
    expect(p.oops).toBeUndefined(); // dropped, not placed at NaN
    expect(flags.some((f) => f.code === 'infeasible')).toBe(true);
    expect([p.dinner.start, p.shower.start]).toEqual(['18:00', '19:15']); // rest of the day is intact
  });
});

describe('compileDay — runtime completion', () => {
  it('G. "already showered" drops the shower; the evening is otherwise intact', () => {
    const p = byId(run([], [], st(TUE, { done: ['shower'] }), TUE).phases);
    expect(p.shower).toBeUndefined();
    expect(p.reading.start).toBe('20:00');
  });

  it('G2. a skipped block drops too (recorded as skipped, not done)', () => {
    const p = byId(run([], [], st(TUE, { skipped: ['shower'] }), TUE).phases);
    expect(p.shower).toBeUndefined();
    expect(p.reading.start).toBe('20:00'); // evening reflows just like a done-drop
  });
});

describe('compileDay — reward economy (bedtime-bank pipe)', () => {
  it('tokens are inert without a tokenPolicy on the baseline', () => {
    const p = byId(run([], [], st(TUE, { tokens: 10 }), TUE).phases);
    expect(p.winddown.end).toBe('21:00'); // bedtime unchanged
  });

  it('with a policy, earned tokens push lights-out later, capped', () => {
    const policy = { ...sampleBaseline, tokenPolicy: { bedtimeMinutesPerToken: 5, bedtimeMaxBonus: 30 } };
    const bedAt = (tokens: number) =>
      byId(compileDay(policy, sampleFixtures, [], [], st(TUE, { tokens }), TUE).phases).winddown.end;
    expect(bedAt(0)).toBe('21:00'); // none earned → base
    expect(bedAt(4)).toBe('21:20'); // +20 min (4 × 5)
    expect(bedAt(10)).toBe('21:30'); // capped at +30
  });
});

describe('compileDay — fixture relocation (occurrence on a non-recur day moves the day)', () => {
  it('moves Wed practice to Tuesday: it appears Tue and is gone from Wed', () => {
    const occ: Occurrence[] = [{ fixtureId: 'soccer-practice', date: dateKey(TUE), at: '18:00' }];
    const tue = byId(run(occ, [], st(TUE), TUE).phases);
    const wed = byId(run(occ, [], st(WED), WED).phases);
    expect(tue['soccer-practice']?.start).toBe('18:00');
    expect(wed['soccer-practice']).toBeUndefined();
  });
  it('an occurrence ON the recur day still just retimes it (no relocation)', () => {
    const occ: Occurrence[] = [{ fixtureId: 'soccer-practice', date: dateKey(WED), at: '17:00' }];
    const wed = byId(run(occ, [], st(WED), WED).phases);
    expect(wed['soccer-practice']?.start).toBe('17:00');
  });
});
