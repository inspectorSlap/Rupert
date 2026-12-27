import { describe, it, expect } from 'vitest';
import {
  classifyDay,
  computePhaseView,
  dateKey,
  fmtCountdown,
  fmt12,
  getReadyWindow,
  guidanceFor,
  milestonesForDay,
  prepProse,
  resolveDayPhases,
  runwayOf,
  toMinutes,
  withFreeTime,
} from '../src/lib/phases';
import type { DayOverride, Phase } from '../src/types';

const P = (id: string, start: string, end?: string, lead?: number): Phase => ({
  id,
  label: id,
  kind: 'free',
  start,
  end,
  accent: '',
  leadMinutes: lead,
});
/** Build a phase with arbitrary extra fields for the new-engine tests. */
const mk = (p: Partial<Phase> & { id: string; start: string }): Phase => ({
  label: p.id,
  kind: 'free',
  accent: '',
  ...p,
});
const at = (hhmm: string): Date => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2026, 0, 15, h, m, 0);
};

describe('computePhaseView', () => {
  const phases = [P('a', '08:00', '09:00'), P('b', '09:00', '12:00', 15), P('c', '15:00')];

  it('picks current + next from the clock and the gap to next', () => {
    const v = computePhaseView(phases, at('08:30'));
    expect(v.current?.id).toBe('a');
    expect(v.next?.id).toBe('b');
    expect(v.minsToNext).toBe(30);
  });

  it('reports progress through the current phase', () => {
    expect(Math.round(computePhaseView(phases, at('08:30')).progressPct * 100)).toBe(50);
  });

  it('raises the alert within the next phase lead time', () => {
    expect(computePhaseView(phases, at('08:50')).alert).toBe(true); // 10m ≤ lead 15
    expect(computePhaseView(phases, at('08:40')).alert).toBe(false); // 20m > lead 15
  });

  it('before the first phase: no current, next is the first', () => {
    const v = computePhaseView(phases, at('06:00'));
    expect(v.current).toBeNull();
    expect(v.next?.id).toBe('a');
  });

  it('after the last phase: current is last, next is null', () => {
    const v = computePhaseView(phases, at('16:00'));
    expect(v.current?.id).toBe('c');
    expect(v.next).toBeNull();
    expect(v.minsToNext).toBeNull();
    expect(v.alert).toBe(false);
  });
});

describe('runwayOf', () => {
  it('derives get-ready and go from prep + travel buffers', () => {
    const r = runwayOf(mk({ id: 'soccer', start: '10:00', prepBuffer: 15, travelBuffer: 15 }));
    expect(r.hasRunway).toBe(true);
    expect(r.getReadyM).toBe(toMinutes('09:30')); // start − prep − travel
    expect(r.goM).toBe(toMinutes('09:45')); // start − travel
  });
  it('a phase with no buffers has no runway', () => {
    expect(runwayOf(mk({ id: 'school', start: '08:30' })).hasRunway).toBe(false);
  });
});

describe('prepProse', () => {
  it('prefers an explicit prep line', () => {
    expect(prepProse(mk({ id: 'x', start: '1:00', prep: 'ball, water' }))).toBe('ball, water');
  });
  it('otherwise joins the checklist labels', () => {
    const p = mk({ id: 'x', start: '1:00', tasks: [{ id: 'a', label: 'Ball' }, { id: 'b', label: 'Water' }] });
    expect(prepProse(p)).toBe('Ball · Water');
  });
  it('is null when there is nothing to bring', () => {
    expect(prepProse(mk({ id: 'x', start: '1:00' }))).toBeNull();
  });
});

describe('guidanceFor', () => {
  const soccer = mk({ id: 'soccer', start: '10:00', end: '11:30', prepBuffer: 15, travelBuffer: 15 });
  const morning = mk({ id: 'a', start: '08:00', end: '09:00' });
  const day = [morning, soccer];

  it('counts down to get-ready before the runway opens', () => {
    const g = guidanceFor(day, at('09:20'));
    expect(g.current).toBeNull(); // "a" ended at 09:00 → gap, no stale current
    expect(g.countdown).toEqual({ to: 'getready', mins: 10, alert: false });
  });
  it('flips to "go" (amber) inside the get-ready window', () => {
    expect(guidanceFor(day, at('09:35')).countdown).toEqual({ to: 'go', mins: 10, alert: true });
  });
  it('counts to start (amber) while travelling', () => {
    expect(guidanceFor(day, at('09:50')).countdown).toEqual({ to: 'start', mins: 10, alert: true });
  });
  it('shows the event as current once it starts', () => {
    const g = guidanceFor(day, at('10:30'));
    expect(g.current?.id).toBe('soccer');
    expect(g.allDone).toBe(false);
  });
  it('reports all-done after the last phase ends', () => {
    const g = guidanceFor(day, at('12:00'));
    expect(g.current).toBeNull();
    expect(g.next).toBeNull();
    expect(g.allDone).toBe(true);
  });
});

describe('getReadyWindow (the checkbox screen)', () => {
  it('an event with a runway stays open from get-ready until the event itself starts', () => {
    const p = mk({ id: 'soccer', kind: 'sport', start: '18:00', prepBuffer: 15, travelBuffer: 15, tasks: [{ id: 'b', label: 'Ball' }] });
    expect(getReadyWindow(p)).toEqual({ start: toMinutes('17:30'), end: toMinutes('18:00') }); // through "time to leave", until kickoff
  });
  it('a dedicated get-ready phase (tasks, no buffers) → the phase itself', () => {
    const p = mk({ id: 'getready', kind: 'getready', start: '08:00', end: '08:30', tasks: [{ id: 'a', label: 'A' }] });
    expect(getReadyWindow(p)).toEqual({ start: toMinutes('08:00'), end: toMinutes('08:30') });
  });
  it('a phase with no tasks has no checkbox window', () => {
    expect(getReadyWindow(mk({ id: 'x', kind: 'school', start: '10:00', end: '11:00' }))).toBeNull();
  });
});

describe('guidanceFor — get-ready screen', () => {
  const soccer = mk({ id: 'soccer', kind: 'sport', start: '18:00', end: '19:30', prepBuffer: 15, travelBuffer: 15, tasks: [{ id: 'b', label: 'Ball' }] });
  it('flags the get-ready phase (checkboxes) while inside its window', () => {
    const g = guidanceFor([soccer], at('17:35'));
    expect(g.getReady?.id).toBe('soccer');
    expect(g.minsToLeave).toBe(10); // until "time to leave" at 17:45
  });
  it('no checkbox screen before the window opens', () => {
    expect(guidanceFor([soccer], at('17:00')).getReady).toBeNull();
  });
  it('keeps the checklist open through "time to leave" until the event starts', () => {
    const g = guidanceFor([soccer], at('17:50')); // past the go nudge (17:45), not yet kickoff
    expect(g.getReady?.id).toBe('soccer');
    expect(g.minsToLeave).toBeLessThanOrEqual(0); // "leave now"
  });
  it('no checkbox screen once the event is in progress', () => {
    expect(guidanceFor([soccer], at('18:30')).getReady).toBeNull();
  });
});

describe('classifyDay (state-not-clock)', () => {
  const goal = (id: string, start: string, end: string) => mk({ id, kind: 'hw', start, end, goal: true });
  const wall = (id: string, start: string, end: string) => mk({ id, kind: 'school', start, end, hard: true });

  it('a soft goal runs upcoming → now → waiting (never auto-done by the clock)', () => {
    const g = goal('hw', '16:30', '17:15');
    const stateAt = (hhmm: string) => classifyDay([g], at(hhmm))[0].state;
    expect(stateAt('16:00')).toBe('upcoming');
    expect(stateAt('17:00')).toBe('now');
    expect(stateAt('18:00')).toBe('waiting'); // past its window, still open — NOT silently "done"
  });

  it('a hard wall that opens after an open goal closes it → missed (recorded outcome)', () => {
    const gr = goal('getready', '08:00', '08:30');
    const school = wall('school', '08:30', '15:00');
    const stateOf = (hhmm: string) =>
      classifyDay([gr, school], at(hhmm)).find((c) => c.phase.id === 'getready')!.state;
    expect(stateOf('08:15')).toBe('now');
    expect(stateOf('08:45')).toBe('missed'); // school started → the morning checklist is closed
  });

  it('a hard wall runs upcoming → now → past and never waits', () => {
    const school = wall('school', '08:30', '15:00');
    const s = (hhmm: string) => classifyDay([school], at(hhmm))[0].state;
    expect([s('08:00'), s('10:00'), s('16:00')]).toEqual(['upcoming', 'now', 'past']);
  });

  it('an earlier wall does not close a LATER goal — the evening goal just waits', () => {
    const school = wall('school', '08:30', '15:00');
    const hw = goal('hw', '16:30', '17:15');
    const st = classifyDay([school, hw], at('20:00')).find((c) => c.phase.id === 'hw')!.state;
    expect(st).toBe('waiting');
  });
});

describe('guidanceFor — waiting goals', () => {
  it('surfaces a past-window goal as waiting and refuses to call the day done', () => {
    const hw = mk({ id: 'hw', kind: 'hw', start: '16:30', end: '17:15', goal: true });
    const g = guidanceFor([hw], at('20:00'));
    expect(g.waiting.map((p) => p.id)).toEqual(['hw']);
    expect(g.allDone).toBe(false);
  });
  it('a finished day (completed goals dropped by compile) is all done', () => {
    const g = guidanceFor([], at('20:00')); // nothing left, nothing waiting
    expect(g.waiting).toEqual([]);
    expect(g.allDone).toBe(true);
  });
});

describe('milestonesForDay', () => {
  it('emits get-ready + go for a runway event, in order', () => {
    const soccer = mk({ id: 'soccer', kind: 'sport', start: '10:00', prepBuffer: 15, travelBuffer: 15, tasks: [{ id: 'b', label: 'Ball' }] });
    const ms = milestonesForDay([soccer]);
    expect(ms.map((m) => [m.kind, m.at])).toEqual([
      ['getready', toMinutes('09:30')],
      ['go', toMinutes('09:45')],
    ]);
  });
  it('a prep phase (tasks, no buffers) pops its checklist at its own start', () => {
    const morning = mk({ id: 'getready', kind: 'getready', start: '08:00', tasks: [{ id: 'a', label: 'A' }] });
    expect(milestonesForDay([morning])).toEqual([{ at: toMinutes('08:00'), kind: 'getready', phase: morning }]);
  });
  it('a confirm phase locks (never a checklist), even with tasks', () => {
    const hw = mk({ id: 'hw', kind: 'hw', start: '17:00', confirm: true, tasks: [{ id: 'hw', label: 'HW' }] });
    expect(milestonesForDay([hw]).map((m) => m.kind)).toEqual(['confirm']);
  });
  it('a plain phase gets a gentle transition nudge', () => {
    expect(milestonesForDay([mk({ id: 'school', kind: 'school', start: '08:30' })]).map((m) => m.kind)).toEqual(['transition']);
  });
  it('entering free time raises no alarm', () => {
    expect(milestonesForDay([mk({ id: 'free', kind: 'free', start: '12:00' })])).toEqual([]);
  });
});

describe('withFreeTime', () => {
  it('fills the gap between an event that ends and the next that starts later', () => {
    const day = [
      mk({ id: 'soccer', kind: 'sport', start: '14:00', end: '16:00' }),
      mk({ id: 'dinner', kind: 'dinner', start: '18:00', end: '18:45' }),
    ];
    const out = withFreeTime(day);
    expect(out.map((p) => p.id)).toEqual(['soccer', 'free-1600', 'dinner']);
    const free = out[1];
    expect([free.kind, free.start, free.end]).toEqual(['free', '16:00', '18:00']);
  });
  it('adds nothing when phases are back-to-back', () => {
    const day = [
      mk({ id: 'a', kind: 'school', start: '09:00', end: '15:00' }),
      mk({ id: 'b', kind: 'rec', start: '15:00', end: '16:00' }),
    ];
    expect(withFreeTime(day).map((p) => p.id)).toEqual(['a', 'b']);
  });
  it('does not open a gap for an end-less (open-ended) phase', () => {
    const day = [
      mk({ id: 'free', kind: 'free', start: '12:00' }), // no end → runs to next
      mk({ id: 'dinner', kind: 'dinner', start: '18:00', end: '18:45' }),
    ];
    expect(withFreeTime(day).map((p) => p.id)).toEqual(['free', 'dinner']);
  });
  it('does not double up before a real free phase', () => {
    const day = [
      mk({ id: 'soccer', kind: 'sport', start: '10:00', end: '11:30' }),
      mk({ id: 'free', kind: 'free', start: '12:00' }),
    ];
    expect(withFreeTime(day).map((p) => p.id)).toEqual(['soccer', 'free']);
  });
});

describe('resolveDayPhases (per-date overrides)', () => {
  // 2026-01-19 is a Monday (weekday "1").
  const monday = new Date(2026, 0, 19, 12, 0, 0);
  const week = { '1': [mk({ id: 'A', start: '08:00' }), mk({ id: 'B', start: '10:00' })] };

  it('uses the weekly template when no override exists', () => {
    expect(resolveDayPhases(week, null, monday).map((p) => p.id)).toEqual(['A', 'B']);
  });
  it('removes ids and upserts by id, re-sorted by start', () => {
    const ov: Record<string, DayOverride> = {
      '2026-01-19': { remove: ['A'], upsert: [mk({ id: 'B', start: '11:00' }), mk({ id: 'C', start: '09:00' })] },
    };
    const out = resolveDayPhases(week, ov, monday);
    expect(out.map((p) => p.id)).toEqual(['C', 'B']); // A removed, C added, B moved to 11:00
    expect(out.find((p) => p.id === 'B')?.start).toBe('11:00');
  });
  it('replaceDay ignores the template entirely', () => {
    const ov: Record<string, DayOverride> = {
      '2026-01-19': { replaceDay: true, upsert: [mk({ id: 'X', start: '09:00' })] },
    };
    expect(resolveDayPhases(week, ov, monday).map((p) => p.id)).toEqual(['X']);
  });
  it('dateKey formats local YYYY-MM-DD', () => {
    expect(dateKey(monday)).toBe('2026-01-19');
  });
});

describe('formatters', () => {
  it('fmtCountdown', () => {
    expect(fmtCountdown(134)).toBe('2h 14m');
    expect(fmtCountdown(9)).toBe('9m');
    expect(fmtCountdown(0)).toBe('now');
  });
  it('fmt12', () => {
    expect(fmt12('08:00')).toBe('8:00 AM');
    expect(fmt12('17:45')).toBe('5:45 PM');
    expect(fmt12('00:05')).toBe('12:05 AM');
  });
  it('toMinutes', () => {
    expect(toMinutes('08:30')).toBe(510);
  });
});
