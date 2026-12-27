import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  OTTO_TAG, isTaggedForOtto, stripTag, selectTaggedEvents,
  parseEventWhen, eventSignature, diffTaggedEvents, buildDerivedOp, calOneOffId,
  parseProposedOp,
  type OttoOpDecision, type LedgerEntryLite,
} from '../src/otto/calendar-interpret';
import { removeOccurrence, upsertOccurrence, type Occurrence } from '../src/otto/schedule-ops-v2';
import type { PersonalCalendarEvent } from '../src/gmail/calendar';

const ev = (p: Partial<PersonalCalendarEvent>): PersonalCalendarEvent => ({
  id: 'ev1', title: '#otto Thing', start: '2026-10-07T19:30:00Z', end: '2026-10-07T20:30:00Z',
  isAllDay: false, ...p,
});

describe('tag selection (the deterministic seam)', () => {
  it('matches the tag case-insensitively anywhere in the title', () => {
    expect(isTaggedForOtto('#otto Chess club')).toBe(true);
    expect(isTaggedForOtto('Chess club #OTTO')).toBe(true);
    expect(isTaggedForOtto('Dentist 3pm')).toBe(false);
    expect(isTaggedForOtto(undefined)).toBe(false);
  });
  it('strips the tag and tidies whitespace for a clean label', () => {
    expect(stripTag('#otto Chess club')).toBe('Chess club');
    expect(stripTag('Chess  #OTTO  club')).toBe('Chess club');
    expect(stripTag('#otto')).toBe('');
  });
  it('selects only tagged events', () => {
    const events = [ev({ id: 'a', title: '#otto Practice' }), ev({ id: 'b', title: 'Work sync' })];
    expect(selectTaggedEvents(events).map(e => e.id)).toEqual(['a']);
  });
  it('OTTO_TAG is #otto', () => expect(OTTO_TAG).toBe('#otto'));
});

describe('parseEventWhen — deterministic WHEN (ET wall-time)', () => {
  it('timed event in EDT → correct ET wall time, date, duration', () => {
    const w = parseEventWhen(ev({ start: '2026-10-07T19:30:00Z', end: '2026-10-07T20:30:00Z' }));
    expect(w).toEqual({ dateKey: '2026-10-07', at: '15:30', durationMin: 60, isAllDay: false });
  });
  it('handles the DST boundary: same wall time from different UTC offsets', () => {
    expect(parseEventWhen(ev({ start: '2026-07-01T21:30:00Z', end: '2026-07-01T22:30:00Z' })).at).toBe('17:30');
    expect(parseEventWhen(ev({ start: '2026-01-15T22:30:00Z', end: '2026-01-15T23:30:00Z' })).at).toBe('17:30');
  });
  it('all-day event keeps its floating date — never tz-shifted to the prior evening', () => {
    const w = parseEventWhen(ev({ start: '2026-11-26', end: '2026-11-27', isAllDay: true }));
    expect(w).toEqual({ dateKey: '2026-11-26', at: null, durationMin: null, isAllDay: true });
  });
});

describe('buildDerivedOp — op-decision → a concrete v2 op', () => {
  const when = parseEventWhen(ev({}));

  it('add_activity → one-off insert, time from the event, stamped source:calendar + stable id', () => {
    const d: OttoOpDecision = { kind: 'add_activity', blockKind: 'rec', detail: 'bring board', reason: 'chess club' };
    const op = buildDerivedOp(d, ev({ title: '#otto Chess club' }), when);
    expect(op.edit!.oneoff).toMatchObject({ id: calOneOffId(ev({})), source: 'calendar', calendarUid: 'ev1', date: '2026-10-07' });
    expect(op.edit!.oneoff!.ops[0]).toMatchObject({ op: 'insert' });
    const block = (op.edit!.oneoff!.ops[0] as any).block;
    expect(block).toMatchObject({ label: 'Chess club', kind: 'rec', duration: 60, place: { at: '15:30' }, detail: 'bring board' });
    expect(op.edit!.proof).toMatchObject({ kind: 'present', date: '2026-10-07', label: 'Chess club' });
  });

  it('add_activity defaults the label to the de-tagged title and clamps an invalid/free kind to rec', () => {
    const op = buildDerivedOp({ kind: 'add_activity', blockKind: 'free', reason: 'x' }, ev({ title: '#otto Piano' }), when);
    expect((op.edit!.oneoff!.ops[0] as any).block).toMatchObject({ label: 'Piano', kind: 'rec' });
  });

  it('add_activity on an all-day event throws rather than invent a time', () => {
    const allDay = parseEventWhen(ev({ start: '2026-10-07', end: '2026-10-08', isAllDay: true }));
    expect(() => buildDerivedOp({ kind: 'add_activity', reason: 'x' }, ev({ isAllDay: true }), allDay)).toThrow(/all-day|add a time/i);
  });

  it('day_off → one-off setFrame open, absent(School) postcondition', () => {
    const op = buildDerivedOp({ kind: 'day_off', reason: 'teacher workday' }, ev({ title: '#otto No school' }), when);
    expect(op.edit!.oneoff!.ops).toEqual([{ op: 'setFrame', frame: 'open' }]);
    expect(op.edit!.oneoff).toMatchObject({ source: 'calendar', calendarUid: 'ev1' });
    expect(op.edit!.proof).toMatchObject({ kind: 'absent', id: 'school' });
  });

  it('half_day → adjustSchool with the extracted bounds + bounds postcondition', () => {
    const op = buildDerivedOp({ kind: 'half_day', end: '12:45', reason: 'early release' }, ev({}), when);
    expect(op.edit!.oneoff!.ops[0]).toMatchObject({ op: 'adjustSchool', end: '12:45' });
    expect(op.edit!.proof).toMatchObject({ kind: 'bounds', id: 'school', end: '12:45' });
  });

  it('relocate_fixture → occurrence at the event date/time (the WHEN is deterministic)', () => {
    const op = buildDerivedOp({ kind: 'relocate_fixture', fixtureId: 'soccer-practice', label: 'Soccer', reason: 'moved to Tue' }, ev({}), when);
    expect(op.edit!.occurrence).toEqual({ fixtureId: 'soccer-practice', date: '2026-10-07', at: '15:30' });
    expect(op.edit!.proof).toMatchObject({ kind: 'present', id: 'soccer-practice' });
  });

  it('skip_fixture → occurrence skip + absent postcondition', () => {
    const op = buildDerivedOp({ kind: 'skip_fixture', fixtureId: 'soccer-practice', reason: 'rained out' }, ev({}), when);
    expect(op.edit!.occurrence).toEqual({ fixtureId: 'soccer-practice', date: '2026-10-07', skip: true });
    expect(op.edit!.proof).toMatchObject({ kind: 'absent', id: 'soccer-practice' });
  });

  it('cancel_activity needs a fixtureId; none → no write', () => {
    expect(() => buildDerivedOp({ kind: 'cancel_activity', reason: 'x' }, ev({}), when)).toThrow(/fixtureId/);
    const none = buildDerivedOp({ kind: 'none', reason: 'informational only' }, ev({}), when);
    expect(none.edit).toBeNull();
  });
});

describe('ledger diff — idempotency + reverse-on-untag', () => {
  const a = ev({ id: 'a', title: '#otto Practice', start: '2026-10-07T19:30:00Z', end: '2026-10-07T20:30:00Z' });
  const b = ev({ id: 'b', title: '#otto Recital',  start: '2026-10-09T23:00:00Z', end: '2026-10-10T00:00:00Z' });

  it('a brand-new tagged event is toApply', () => {
    const { toApply, unchangedUids, toReverseUids } = diffTaggedEvents([a], []);
    expect(toApply.map(e => e.id)).toEqual(['a']);
    expect(unchangedUids).toEqual([]);
    expect(toReverseUids).toEqual([]);
  });
  it('an unchanged tagged event (matching signature) is skipped — idempotent re-sync', () => {
    const ledger: LedgerEntryLite[] = [{ calendarUid: 'a', signature: eventSignature(a) }];
    const { toApply, unchangedUids } = diffTaggedEvents([a], ledger);
    expect(toApply).toEqual([]);
    expect(unchangedUids).toEqual(['a']);
  });
  it('an edited event (new start time) re-applies', () => {
    const ledger: LedgerEntryLite[] = [{ calendarUid: 'a', signature: eventSignature(a) }];
    const edited = { ...a, start: '2026-10-07T20:00:00Z' };
    expect(diffTaggedEvents([edited], ledger).toApply.map(e => e.id)).toEqual(['a']);
  });
  it('a ledger entry no longer tagged/present is toReverse (untag or delete)', () => {
    const ledger: LedgerEntryLite[] = [
      { calendarUid: 'a', signature: eventSignature(a) },
      { calendarUid: 'b', signature: eventSignature(b) },
    ];
    const { toReverseUids } = diffTaggedEvents([a], ledger, new Date('2026-10-08T12:00:00Z'));
    expect(toReverseUids).toEqual(['b']);
  });
  it('an event that has ended is forgotten, never reversed; one deleted before its end is reversed', () => {
    const at = (now: string, entry: Partial<LedgerEntryLite>) => {
      const { toReverseUids, toForgetUids } = diffTaggedEvents([], [{ calendarUid: 'x', signature: 's', ...entry }], new Date(now));
      return { reversed: toReverseUids.length, forgotten: toForgetUids.length };
    };
    const reversed = { reversed: 1, forgotten: 0 }, forgotten = { reversed: 0, forgotten: 1 };
    expect(at('2026-10-07T20:29:00Z', { date: '2026-10-07', end: a.end })).toEqual(reversed);
    expect(at('2026-10-07T20:30:00Z', { date: '2026-10-07', end: a.end })).toEqual(forgotten);
    // All day on the 7th: the calendar gives the 8th as its end, at local midnight.
    expect(at('2026-10-08T03:59:00Z', { date: '2026-10-07', end: '2026-10-08' })).toEqual(reversed);
    expect(at('2026-10-08T04:00:00Z', { date: '2026-10-07', end: '2026-10-08' })).toEqual(forgotten);
    // Saved before ends were kept.
    expect(at('2026-10-07T18:00:00Z', { date: '2026-10-07' })).toEqual(reversed);
    expect(at('2026-10-08T12:00:00Z', { date: '2026-10-07' })).toEqual(forgotten);
  });
  it('eventSignature changes iff title/start/end/description change', () => {
    expect(eventSignature(a)).toBe(eventSignature({ ...a }));
    expect(eventSignature(a)).not.toBe(eventSignature({ ...a, description: 'now with a note' }));
  });
});

describe('parseProposedOp — coerce the LLM tool_use into a safe decision', () => {
  const toolBlock = (input: any) => [{ type: 'tool_use', name: 'propose_otto_op', input }];

  it('parses a well-formed proposal', () => {
    const d = parseProposedOp(toolBlock({ kind: 'relocate_fixture', fixtureId: 'soccer-practice', label: 'Soccer', reason: 'moved' }));
    expect(d).toMatchObject({ kind: 'relocate_fixture', fixtureId: 'soccer-practice', label: 'Soccer', reason: 'moved' });
  });
  it('an unknown/missing kind falls back to none (never guess an action)', () => {
    expect(parseProposedOp(toolBlock({ kind: 'teleport', reason: 'x' })).kind).toBe('none');
    expect(parseProposedOp(toolBlock({ reason: 'x' })).kind).toBe('none');
    expect(parseProposedOp([]).kind).toBe('none');
  });
  it('drops non-string / blank fields to undefined and defaults a reason', () => {
    const d = parseProposedOp(toolBlock({ kind: 'add_activity', fixtureId: 123, label: '  ', detail: 'bring cleats' }));
    expect(d.fixtureId).toBeUndefined();
    expect(d.label).toBeUndefined();
    expect(d.detail).toBe('bring cleats');
    expect(d.reason).toBeTruthy();
  });
  it('ignores a tool_use block with a different name', () => {
    expect(parseProposedOp([{ type: 'tool_use', name: 'something_else', input: { kind: 'day_off', reason: 'x' } }]).kind).toBe('none');
  });
});

describe('removeOccurrence — the reverse of an upserted relocation', () => {
  it('removes only the (fixtureId,date) pair', () => {
    let list: Occurrence[] = [];
    list = upsertOccurrence(list, { fixtureId: 'soccer-practice', date: '2026-10-07', at: '15:30' });
    list = upsertOccurrence(list, { fixtureId: 'piano', date: '2026-10-07' });
    list = removeOccurrence(list, 'soccer-practice', '2026-10-07');
    expect(list).toEqual([{ fixtureId: 'piano', date: '2026-10-07' }]);
  });
});
