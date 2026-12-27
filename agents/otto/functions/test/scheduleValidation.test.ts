import { describe, expect, it } from 'vitest';
import { sampleBaseline } from '../src/lib/scheduleV2/seedData';
import { cascadeFixtureRemoval, parseSchedulePatch, validateScheduleSource } from '../src/lib/scheduleV2/validation';
import { sampleFixtures } from './_fixtures';

const day = '2028-02-29';
const validSource = { tz: 'America/New_York', baseline: sampleBaseline, fixtures: [], occurrences: [], oneoffs: [] };
const event = { id: 'parent-dinner', date: day, label: 'Early dinner' };
const block = { id: 'extra-dinner', label: 'Dinner', duration: 30, move: 'bumpable', tag: 'meal', kind: 'dinner', place: { window: ['wake', 'sleep'] } };

describe('schedule source validation', () => {
  it('accepts the real seed, a real fixture, leap day, implicit walls and a simple reminder', () => {
    expect(validateScheduleSource(validSource)).toEqual(validSource);
    const source = {
      ...validSource,
      fixtures: sampleFixtures,
      occurrences: [{ fixtureId: 'soccer-practice', date: day, at: '17:00' }],
      oneoffs: [
        { ...event, ops: [{ op: 'insert', block }] },
        { id: 'reminder', date: day, label: 'Picture day', kind: 'note', scope: 'week', ops: [] },
      ],
    };
    expect(validateScheduleSource(source)).toEqual(source);
  });

  it.each([
    { expectedRevision: -1, fixtures: [] },
    { expectedRevision: 0.5, fixtures: [] },
    { expectedRevision: Number.MAX_SAFE_INTEGER + 1, fixtures: [] },
    { expectedRevision: 0, fixtures: [], revision: 0 },
    { expectedRevision: 0, baseline: null },
    { expectedRevision: 0, oneoffs: 'not an array' },
    { expectedRevision: 0, occurrences: [{ fixtureId: 'soccer-practice\n', date: day }] },
    { expectedRevision: 0, occurrences: [{ fixtureId: 'soccer-practice', date: '2026-02-29' }] },
    { expectedRevision: 0, occurrences: [{ fixtureId: 'soccer-practice', date: day, at: '17:00\n' }] },
    { expectedRevision: 0, fixtures: [{ ...sampleFixtures[0], recur: { days: [4, 4] } }] },
    { expectedRevision: 0, oneoffs: [{ ...event, ops: [{ op: 'setFrame', frame: 'unknown' }] }] },
    { expectedRevision: 0, oneoffs: [{ ...event, ops: [{ op: 'insert', block: { ...block, prep: { tasks: [{ id: 'water', title: 'wrong key' }] } } }] }] },
    { expectedRevision: 0, oneoffs: [{ ...event, ops: [{ op: 'insert', block: { ...block, place: { at: '18:00', prefer: '17:00' } } }] }] },
    { expectedRevision: 0, oneoffs: [{ ...event, ops: [{ op: 'insert', block: { ...block, duration: 0 } }] }] },
    { expectedRevision: 0, oneoffs: [{ ...event, ops: [{ op: 'insert', block: { ...block, minDuration: 31 } }] }] },
  ])('rejects malformed or unknown fields in %j', input => {
    expect(() => parseSchedulePatch(input)).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
  });

  it('rejects duplicate fixture IDs and duplicate or dangling occurrence references', () => {
    const sameOccurrence = { fixtureId: 'soccer-practice', date: day, at: '17:00' };
    expect(() => validateScheduleSource({ ...validSource, fixtures: [sampleFixtures[0], sampleFixtures[0]] })).toThrow(/duplicate fixture/i);
    expect(() => validateScheduleSource({
      ...validSource, fixtures: sampleFixtures, occurrences: [sameOccurrence, { ...sameOccurrence, at: '18:00' }],
    })).toThrow(/duplicate occurrence/i);
    expect(() => validateScheduleSource({ ...validSource, fixtures: [], occurrences: [sameOccurrence] })).toThrow(/unknown fixture/i);
  });

  it.each([
    [{ ...event, ops: [{ op: 'adjustSchool', end: '06:00' }] }],
    [{ ...event, ops: [{ op: 'insert', block: { ...block, place: { endBefore: 'unknown' } } }] }],
    [{ ...event, ops: [{ op: 'cancel', target: { id: 'not-there' } }] }],
    [{ ...event, ops: [{ op: 'insert', block }] }, { ...event, date: '2028-03-01', ops: [{ op: 'insert', block }] }],
  ])('rejects semantically invalid known-shape input %j', oneoffs => {
    expect(() => validateScheduleSource({ ...validSource, oneoffs })).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
  });

  it('scopes inserted block IDs to their one-off, so a "Dinner" or a second "Karate" never collides', () => {
    const dinner = { id: 'dinner', label: 'Dinner', kind: 'rec', tag: 'activity', duration: 60, move: 'fixed', place: { at: '17:00' } };
    const source = { ...validSource, oneoffs: [
      { id: 'add-dinner', date: day, label: 'Dinner', ops: [{ op: 'insert', block: dinner }] },
      { id: 'add-karate-1', date: day, label: 'Karate', ops: [{ op: 'insert', block: { ...dinner, id: 'karate' } }] },
      { id: 'add-karate-2', date: day, label: 'Karate', ops: [{ op: 'insert', block: { ...dinner, id: 'karate' } }] },
    ] };
    expect(validateScheduleSource(source)).toEqual(source);
    // Two inserts of one ID in the same one-off are still a mistake.
    expect(() => validateScheduleSource({ ...validSource, oneoffs: [
      { id: 'twice', date: day, label: 'Twice', ops: [{ op: 'insert', block: dinner }, { op: 'insert', block: dinner }] },
    ] })).toThrow(/duplicate inserted/i);
  });

  it('treats a school adjustment on a date without school as a no-op, either way round', () => {
    const saturday = '2028-03-04';
    expect(() => validateScheduleSource({ ...validSource, oneoffs: [
      { id: 'half-day', date: saturday, label: 'Half day', ops: [{ op: 'adjustSchool', end: '12:00' }] },
    ] })).not.toThrow();
    expect(() => validateScheduleSource({ ...validSource, oneoffs: [
      { id: 'half-day', date: day, label: 'Half day', ops: [{ op: 'adjustSchool', end: '12:00' }] },
      { id: 'snow-day', date: day, label: 'Snow day', ops: [{ op: 'setFrame', frame: 'open' }] },
    ] })).not.toThrow();
  });

  it('cascades a removed fixture to its occurrences and the one-off effects aimed at it', () => {
    const [first, ...rest] = sampleFixtures;
    const previous = { ...validSource, fixtures: sampleFixtures,
      occurrences: [{ fixtureId: first.id, date: day, at: '17:00' }],
      oneoffs: [
        { id: 'cancel-it', date: day, label: 'Cancel', ops: [{ op: 'cancel', target: { id: first.id } }] },
        { id: 'mixed', date: day, label: 'Mixed', ops: [{ op: 'cancel', target: { id: first.id } }, { op: 'insert', block }] },
      ] } as Parameters<typeof cascadeFixtureRemoval>[0];
    const { source, changed } = cascadeFixtureRemoval(previous, { ...previous, fixtures: rest });
    expect(changed).toEqual(['occurrences', 'oneoffs']);
    expect(source.occurrences).toEqual([]);
    expect(source.oneoffs).toEqual([{ id: 'mixed', date: day, label: 'Mixed', ops: [{ op: 'insert', block }] }]);
    expect(() => validateScheduleSource(source)).not.toThrow();
    expect(cascadeFixtureRemoval(previous, previous)).toEqual({ source: previous, changed: [] });
  });
});
