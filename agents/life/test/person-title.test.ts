import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { humanCalendarTitle, FAMILY_IDENTITY, OTTO_TAG } from '../src/otto/person-title';
import { isTaggedForOtto, stripTag, OTTO_TAG as SYNC_TAG } from '../src/otto/calendar-interpret';

describe('humanCalendarTitle', () => {
  it('turns the Otto tag into Child', () => {
    expect(humanCalendarTitle('#Otto Soccer game!')).toBe('Child: Soccer game!');
    expect(humanCalendarTitle('#Otto Soccer Practice! Example Lane')).toBe('Child: Soccer Practice! Example Lane');
    expect(humanCalendarTitle('Soccer #otto')).toBe('Child: Soccer');
    expect(humanCalendarTitle('#otto')).toBe("Child's event");
  });
  it('leaves untagged titles alone', () => {
    expect(humanCalendarTitle('Child Picture Day!')).toBe('Child Picture Day!');
    expect(humanCalendarTitle('Dentist')).toBe('Dentist');
    expect(humanCalendarTitle(undefined)).toBe('');
  });
  it("Otto's own sync still sees the tag (one source of truth)", () => {
    expect(SYNC_TAG).toBe(OTTO_TAG);
    expect(isTaggedForOtto('#Otto Soccer game!')).toBe(true);
    expect(stripTag('#Otto Soccer game!')).toBe('Soccer game!');
  });
  it('the prompt line names Child as the son and Otto as software', () => {
    expect(FAMILY_IDENTITY).toMatch(/Child is Operator's son/);
    expect(FAMILY_IDENTITY).toMatch(/never call Child "Otto"/);
  });
});
