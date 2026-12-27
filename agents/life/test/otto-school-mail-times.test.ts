import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { timeStated, withStatedTimes, gateItem, mailForPrompt, type SchoolItem } from '../src/otto/school-mail-interpret';

const item = (o: Partial<SchoolItem>): SchoolItem => ({ date: '2026-11-25', kind: 'early_dismissal', label: 'Half day', audience: 'all', evidence: 'e', ...o });

describe('timeStated: the usual ways an email writes a time', () => {
  const cases: [string, string, boolean][] = [
    ['13:00', 'Early dismissal at 1:00 PM on Wednesday', true],
    ['13:00', 'dismissal at 1pm', true],
    ['13:00', 'dismissal at 1 p.m.', true],
    ['13:00', 'dismissal at 13:00', true],
    ['14:40', 'The parade steps off at 2:40.', true],
    ['12:00', 'pickup at noon', true],
    ['12:00', 'Half Days: 11/2, 11/25 and 12/23', false],
    ['08:00', 'Picture Day is Wednesday 10/21!', false],
    ['13:00', 'Room 11:00 and 21:00 hours', false],
    ['13:00', 'grades 1-3', false],
  ];
  for (const [t, mail, want] of cases) it(`${t} in "${mail}" → ${want}`, () => expect(timeStated(t, mail)).toBe(want));
  it('a value that is not HH:mm is never stated', () => expect(timeStated('1pm', 'at 1pm')).toBe(false));
});

describe('withStatedTimes', () => {
  it('drops an end the email never states, and the half day falls back to the 1:00 PM pickup', () => {
    const { item: it, dropped } = withStatedTimes(item({ end: '12:00' }), 'Half Days: 11/2, 11/25 and 12/23');
    expect(dropped).toEqual(['end 12:00']);
    expect(it).not.toHaveProperty('end');
    expect(gateItem(it, { today: '2026-11-08', grade: 4 })).toMatchObject({ ok: true, write: { summary: 'Half day, 1:00 PM pickup, Wed Nov 25' } });
  });
  it('keeps a time the email states, so its pickup stands', () => {
    const { item: it, dropped } = withStatedTimes(item({ end: '12:30' }), 'Dismissal will be at 12:30 that day.');
    expect(dropped).toEqual([]);
    expect(it.end).toBe('12:30');
  });
  it('drops a made-up start on an event, and a flyer counts as the email', () => {
    const pic = item({ kind: 'event', label: 'Picture day', date: '2026-10-21', at: '08:00' });
    expect(withStatedTimes(pic, 'Picture Day is Wednesday 10/21!').dropped).toEqual(['at 08:00']);
    const withFlyer = mailForPrompt('See the flyer.', [{ filename: 'pic.png', status: 'read', text: 'Photos begin 8:00 AM' } as any]);
    expect(withStatedTimes(pic, withFlyer).dropped).toEqual([]);
  });
  it('an item with no times is left as it was', () => {
    const plain = item({ kind: 'dress_up', label: 'Wear green' });
    expect(withStatedTimes(plain, 'Wear green Friday')).toEqual({ item: plain, dropped: [] });
  });
});
