import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  verifyOutcome,
  phaseMatches,
  phaseIdMatches,
  summarizeCompiled,
  ottoActionGrounding,
  type OttoExpectation,
} from '../src/otto/verify';
import type { Phase } from '../src/otto/schedule-ops-v2';

const p = (id: string, label: string, start: string, end?: string, kind = 'free'): Phase =>
  ({ id, label, kind, start, ...(end ? { end } : {}) });
const SCHOOL_DAY: Phase[] = [
  p('getready', 'Get ready for school', '07:30', '08:30', 'getready'),
  p('school', 'School', '08:30', '15:00', 'school'),
  p('hw', 'Homework', '16:30', '17:00', 'hw'),
  p('dinner', 'Dinner', '18:00', '18:45', 'dinner'),
  p('bed', 'Lights out', '21:00', '21:30', 'bed'),
];

describe('phaseMatches', () => {
  it('matches by id', () => {
    expect(phaseMatches(p('school', 'School', '08:30'), { id: 'school' })).toBe(true);
    expect(phaseMatches(p('school', 'School', '08:30'), { id: 'hw' })).toBe(false);
  });
  it('matches by exact label (case-insensitive)', () => {
    expect(phaseMatches(p('x', 'Soccer Practice', '18:00'), { label: 'soccer practice' })).toBe(true);
  });
  it('matches by slugified label → id', () => {
    expect(phaseMatches(p('soccer-practice', 'Practice', '18:00'), { label: 'Soccer Practice' })).toBe(true);
  });
  it('no match when neither id nor label given', () => {
    expect(phaseMatches(p('x', 'X', '1:00'), {})).toBe(false);
  });
});

describe('verifyOutcome — present (add)', () => {
  it('verified when the added event is on the compiled day', () => {
    const withRelative = [...SCHOOL_DAY, p('relative-dinner', 'Relative dinner', '16:00')];
    const exp: OttoExpectation = { kind: 'present', date: '2026-09-23', label: 'Relative dinner', id: 'relative-dinner' };
    const v = verifyOutcome(withRelative, exp);
    expect(v.verified).toBe(true);
    expect(v.reason).toContain('is on the compiled 2026-09-23');
  });

  it('NOT verified when the added event never appears (write reached the wrong model)', () => {
    const exp: OttoExpectation = { kind: 'present', date: '2026-09-23', label: 'Relative dinner', id: 'relative-dinner' };
    const v = verifyOutcome(SCHOOL_DAY, exp);
    expect(v.verified).toBe(false);
    expect(v.reason).toContain('did not reach what the kiosk renders');
  });
});

describe('verifyOutcome — absent (remove)', () => {
  it('verified when the removed event is gone from the compiled day', () => {
    const noSchool = SCHOOL_DAY.filter(x => x.id !== 'school');
    const exp: OttoExpectation = { kind: 'absent', date: '2026-09-21', id: 'school', label: 'School' };
    const v = verifyOutcome(noSchool, exp);
    expect(v.verified).toBe(true);
  });
  it('NOT verified when the "removed" event is still on the compiled day (the v1→v2 divergence bug)', () => {
    const exp: OttoExpectation = { kind: 'absent', date: '2026-09-21', id: 'school', label: 'School' };
    const v = verifyOutcome(SCHOOL_DAY, exp);
    expect(v.verified).toBe(false);
    expect(v.reason).toContain('STILL on the compiled 2026-09-21');
  });
});

describe('verifyOutcome — windows', () => {
  it('verified when wake + bedtime match the compiled ends', () => {
    const exp: OttoExpectation = { kind: 'windows', date: '2026-09-22', wake: '07:30', bedtime: '21:30' };
    const v = verifyOutcome(SCHOOL_DAY, exp);
    expect(v.verified).toBe(true);
  });
  it('NOT verified when the compiled day does not reflect the requested wake', () => {
    const exp: OttoExpectation = { kind: 'windows', date: '2026-09-22', wake: '09:00' };
    const v = verifyOutcome(SCHOOL_DAY, exp);
    expect(v.verified).toBe(false);
    expect(v.reason).toContain('wake ✗');
  });
  it('NOT verified (safe) when there is no postcondition to check', () => {
    const exp: OttoExpectation = { kind: 'windows', date: '2026-09-22' };
    expect(verifyOutcome(SCHOOL_DAY, exp).verified).toBe(false);
  });
});

describe('verifyOutcome — bounds (half-day: school re-bounded)', () => {
  const halfDay = [
    p('getready', 'Get ready for school', '07:30', '08:30', 'getready'),
    p('school', 'School', '08:30', '12:45', 'school'),
    p('dinner', 'Dinner', '18:00', '18:45', 'dinner'),
  ];
  it('verified when the school block ends at the requested time', () => {
    const v = verifyOutcome(halfDay, { kind: 'bounds', date: '2026-09-22', id: 'school', label: 'School', end: '12:45' });
    expect(v.verified).toBe(true);
  });
  it('NOT verified when the school block still ends at the old time (op dropped)', () => {
    const v = verifyOutcome(SCHOOL_DAY, { kind: 'bounds', date: '2026-09-22', id: 'school', label: 'School', end: '12:45' });
    expect(v.verified).toBe(false);
    expect(v.reason).toContain('end ✗');
  });
  it('NOT verified when the block is missing entirely', () => {
    expect(verifyOutcome([], { kind: 'bounds', date: 'D', id: 'school', end: '12:45' }).verified).toBe(false);
  });
});

describe('verifyOutcome — empty compiled day', () => {
  it('present → not verified; absent → verified; observed reads (empty day)', () => {
    const present = verifyOutcome([], { kind: 'present', date: 'D', label: 'X' });
    const absent = verifyOutcome([], { kind: 'absent', date: 'D', label: 'X' });
    expect(present.verified).toBe(false);
    expect(absent.verified).toBe(true);
    expect(present.observed).toBe('(empty day)');
  });
});

describe('summarizeCompiled', () => {
  it('renders label@start, comma-joined', () => {
    expect(summarizeCompiled([p('a', 'Alpha', '07:00'), p('b', 'Beta', '08:00')])).toBe('Alpha@07:00, Beta@08:00');
  });
});

describe('ottoActionGrounding — the grounding.* the judge/lens see', () => {
  it('carries kind/applied/verified/detail as grounding.* keys', () => {
    const v = verifyOutcome(SCHOOL_DAY, { kind: 'absent', date: '2026-09-21', id: 'school', label: 'School' });
    const g = ottoActionGrounding('remove_event', true, v);
    expect(g['grounding.otto_action_kind']).toBe('remove_event');
    expect(g['grounding.otto_action_applied']).toBe('true');
    expect(g['grounding.otto_action_verified']).toBe('false');
    expect(g['grounding.otto_action_detail']).toContain('STILL on the compiled');
    expect(Object.keys(g).every(k => k.startsWith('grounding.'))).toBe(true);
  });

  it('applied:false when nothing was written (no verification run)', () => {
    const g = ottoActionGrounding('remove_event', false, null);
    expect(g['grounding.otto_action_applied']).toBe('false');
    expect(g['grounding.otto_action_verified']).toBe('false');
    expect(g['grounding.otto_action_detail']).toContain('not applied');
  });
});

describe('verifyOutcome — present with a requested time', () => {
  const exp: OttoExpectation = { kind: 'present', date: '2026-11-07', label: 'Going to the farm!', id: 'going-to-the-farm', start: '13:00' };
  it('verified when the event compiles at the requested time', () => {
    expect(verifyOutcome([...SCHOOL_DAY, p('going-to-the-farm', 'Going to the farm!', '13:00')], exp).verified).toBe(true);
  });
  it('NOT verified when only a same-named block at another time is there', () => {
    const v = verifyOutcome([...SCHOOL_DAY, p('going-to-the-farm', 'Going to the farm!', '09:00')], exp);
    expect(v.verified).toBe(false);
    expect(v.reason).toContain('not the requested 13:00');
  });
});
describe('scoped inserted-block ids', () => {
  it('a raw id matches its own one-off\'s scoped id, and the raw id from today\'s Otto', () => {
    expect(phaseIdMatches('add-dentist-2026-11-27:dentist', 'dentist', 'add-dentist-2026-11-27')).toBe(true);
    expect(phaseIdMatches('dentist', 'dentist', 'add-dentist-2026-11-27')).toBe(true);
    expect(phaseIdMatches('add-dentist-2026-11-27:dentist', 'add-dentist-2026-11-27:dentist')).toBe(true);
  });
  it("named with its one-off, another one-off's insert of the same block is not it", () => {
    expect(phaseIdMatches('cal-xyz:dentist', 'dentist', 'add-dentist-2026-11-27')).toBe(false);
  });
  it('named without a one-off (a cancel of a raw id), every scoped copy matches', () => {
    expect(phaseIdMatches('cal-xyz:dentist', 'dentist')).toBe(true);
    expect(phaseIdMatches('dentist-2', 'dentist')).toBe(false);
  });
  it('verifies present and absent through scoped ids', () => {
    const day = [p('add-dentist-2026-11-27:dentist', 'Dentist visit', '15:00')];
    expect(verifyOutcome(day, { kind: 'present', date: '2026-11-27', id: 'dentist', oneoffId: 'add-dentist-2026-11-27', start: '15:00' }).verified).toBe(true);
    expect(verifyOutcome(day, { kind: 'absent', date: '2026-11-27', id: 'dentist' }).verified).toBe(false);
    expect(phaseMatches(day[0], { label: 'dentist', oneoffId: 'add-dentist-2026-11-27' })).toBe(true);
  });
});
