import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  buildDayOff, buildHalfDay, buildCancel, buildInsert, buildBlock, buildOccurrence, buildNote,
  upsertOneOff, upsertOccurrence, removeOneOff, summarizeV2, blockTargetId,
  type OneOff, type Occurrence,
} from '../src/otto/schedule-ops-v2';

describe('one-off builders', () => {
  it('buildDayOff → setFrame:open, stable id', () => {
    const o = buildDayOff('2026-09-21');
    expect(o).toMatchObject({ id: 'day-off-2026-09-21', date: '2026-09-21', label: 'No school', source: 'manual' });
    expect(o.ops).toEqual([{ op: 'setFrame', frame: 'open' }]);
  });

  it('buildHalfDay → adjustSchool with only the provided bounds', () => {
    const o = buildHalfDay('2026-09-22', { end: '12:45' });
    expect(o.ops[0]).toEqual({ op: 'adjustSchool', end: '12:45' });
    expect(o.id).toBe('half-day-2026-09-22');
  });
  it('buildHalfDay rejects empty bounds and bad times', () => {
    expect(() => buildHalfDay('2026-09-22', {})).toThrow(/at least one/);
    expect(() => buildHalfDay('2026-09-22', { end: '25:00' })).toThrow(/HH:mm/);
  });

  it('buildCancel → cancel by id/tag, slugified id', () => {
    expect(buildCancel('2026-09-27', { id: 'soccer-game' }).ops[0]).toEqual({ op: 'cancel', target: { id: 'soccer-game' } });
    expect(buildCancel('2026-09-27', { tag: 'activity' }).id).toBe('cancel-activity-2026-09-27');
  });

  it('buildInsert wraps a block in an insert op', () => {
    const b = buildBlock({ label: 'Dentist', at: '10:00', duration: 45 });
    const o = buildInsert('2026-09-23', b);
    expect(o.ops[0]).toMatchObject({ op: 'insert' });
    expect((o.ops[0] as any).block.place).toEqual({ at: '10:00' });
    expect(o.id).toBe('add-dentist-2026-09-23');
  });
});

describe('buildBlock', () => {
  it('defaults kind/tag/duration/move and pins the clock time', () => {
    const b = buildBlock({ label: 'Piano', at: '16:30' });
    expect(b).toMatchObject({ id: 'piano', label: 'Piano', kind: 'rec', tag: 'activity', duration: 60, move: 'fixed', place: { at: '16:30' } });
  });
  it('requires label + valid at', () => {
    expect(() => buildBlock({ label: '', at: '10:00' })).toThrow(/label/);
    expect(() => buildBlock({ label: 'X', at: 'noon' })).toThrow(/at/);
  });
});

describe('buildOccurrence', () => {
  it('carries fixtureId/date/at/skip', () => {
    expect(buildOccurrence({ fixtureId: 'soccer-practice', date: '2026-09-23', at: '18:00' }))
      .toEqual({ fixtureId: 'soccer-practice', date: '2026-09-23', at: '18:00' });
    expect(buildOccurrence({ fixtureId: 'soccer-game', date: '2026-09-27', skip: true }))
      .toEqual({ fixtureId: 'soccer-game', date: '2026-09-27', skip: true });
  });
  it('validates date + time', () => {
    expect(() => buildOccurrence({ fixtureId: 'x', date: '9/23' })).toThrow(/YYYY-MM-DD/);
    expect(() => buildOccurrence({ fixtureId: 'x', date: '2026-09-23', at: '99:99' })).toThrow(/HH:mm/);
  });
});

describe('merge helpers (edit-what-you-fetched)', () => {
  it('upsertOneOff replaces by id, else appends', () => {
    const a = buildDayOff('2026-09-21');
    const list = upsertOneOff([], a);
    expect(list).toHaveLength(1);
    const replaced = upsertOneOff(list, buildDayOff('2026-09-21', 'Teacher day'));
    expect(replaced).toHaveLength(1);
    expect(replaced[0].label).toBe('Teacher day');
    const appended = upsertOneOff(replaced, buildDayOff('2026-11-23'));
    expect(appended).toHaveLength(2);
  });
  it('upsertOccurrence keys on (fixtureId, date)', () => {
    const o1: Occurrence = { fixtureId: 'soccer-practice', date: '2026-09-23', at: '18:00' };
    const list = upsertOccurrence([], o1);
    const moved = upsertOccurrence(list, { fixtureId: 'soccer-practice', date: '2026-09-23', at: '17:30' });
    expect(moved).toHaveLength(1);
    expect(moved[0].at).toBe('17:30');
    const other = upsertOccurrence(moved, { fixtureId: 'soccer-game', date: '2026-09-23', at: '14:00' });
    expect(other).toHaveLength(2);
  });
  it('removeOneOff drops by id', () => {
    const list: OneOff[] = [buildDayOff('2026-09-21'), buildDayOff('2026-11-23')];
    expect(removeOneOff(list, 'day-off-2026-09-21')).toHaveLength(1);
  });
});

describe('buildNote', () => {
  it('is a whole-day note with a chat-note id, never mail-', () => {
    expect(buildNote('2026-11-13', '  Wear green ')).toEqual({ id: 'chat-note-wear-green-2026-11-13', date: '2026-11-13', label: 'Wear green', source: 'manual', kind: 'note', scope: 'day', ops: [] });
  });
  it('caps the label at 40 characters and keeps scope week', () => {
    const n = buildNote('2026-11-09', 'x'.repeat(60), 'week');
    expect(n.label).toHaveLength(40);
    expect(n.scope).toBe('week');
  });
  it('rejects a bad date or empty label', () => {
    expect(() => buildNote('Nov 13', 'Wear green')).toThrow();
    expect(() => buildNote('2026-11-13', '  ')).toThrow();
  });
});

describe('summarizeV2', () => {
  it('renders frames, fixtures, occurrences, one-offs', () => {
    const s = {
      tz: 'America/New_York',
      baseline: { frames: { school: { wake: '07:30', sleep: '21:30', anchors: [{ role: 'block', label: 'School', at: '08:30', end: '15:00' }] }, open: { wake: '09:00', sleep: '22:00', anchors: [] } } },
      fixtures: [{ id: 'soccer-practice', label: 'Practice', recur: { days: [1, 3], pick: 'one' }, at: '18:00' }],
      occurrences: [{ fixtureId: 'soccer-practice', date: '2026-09-23', at: '18:00' }],
      oneoffs: [buildDayOff('2026-09-21')],
    };
    const out = summarizeV2(s);
    expect(out).toContain('School 08:30–15:00');
    expect(out).toContain('Practice (id:soccer-practice)');
    expect(out).toContain('soccer-practice on 2026-09-23 (Wed) @ 18:00');
    expect(out).toContain('2026-09-21 (Mon): No school — setFrame');
  });
  it('marks day notes as notes, so chat can find their ids', () => {
    const out = summarizeV2({ oneoffs: [buildNote('2026-11-13', 'Wear green'), buildNote('2026-11-09', 'Spirit week', 'week')] });
    expect(out).toContain('2026-11-13 (Fri): Wear green — day note (id:chat-note-wear-green-2026-11-13)');
    expect(out).toContain('Spirit week — day note (all week)');
  });
  it('handles an empty schedule without throwing', () => {
    expect(summarizeV2({})).toContain('(none)');
  });
});

describe('blockTargetId (scoped inserted-block ids, otto #53)', () => {
  const insert = buildInsert('2026-11-27', buildBlock({ label: 'Dentist', at: '15:00' }));
  it("turns Otto's scoped phase id of an insert on that date into the raw block id a target names", () => {
    expect(blockTargetId([insert], '2026-11-27', 'add-dentist-2026-11-27:dentist')).toBe('dentist');
  });
  it('leaves a raw id, a fixture id, and a scoped id from another date as they are', () => {
    expect(blockTargetId([insert], '2026-11-27', 'dentist')).toBe('dentist');
    expect(blockTargetId([insert], '2026-11-27', 'soccer-practice')).toBe('soccer-practice');
    expect(blockTargetId([insert], '2026-11-28', 'add-dentist-2026-11-27:dentist')).toBe('add-dentist-2026-11-27:dentist');
  });
});
