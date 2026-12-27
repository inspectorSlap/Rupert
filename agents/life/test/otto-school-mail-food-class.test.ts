import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  gateItem, planItem, planNotHisDays, planStrayDays, classDaysOf, kioskEntries, kioskLines, parseExtraction,
  foodSkip, isClassDay, sameWriteDays, yearAfterSend, realReason, NO_REASON, EXTRACT_TOOL, CLASS_PREFIX, knownSameAs,
  type SchoolItem, type GateContext,
} from '../src/otto/school-mail-interpret';
import { strictToolProblems } from '../src/platform/strict-tools';
import type { OneOff } from '../src/otto/schedule-ops-v2';

const note = (id: string, date: string, label: string): OneOff => ({ id, date, label, source: 'manual', kind: 'note', scope: 'day', ops: [] });
const item = (o: Partial<SchoolItem>): SchoolItem => ({ date: '2026-11-20', kind: 'event', label: 'Pizza day', audience: 'all', evidence: 'EVERY Friday is Pizza Day at DEMO!', ...o });
const CTX: GateContext = { today: '2026-11-14', grade: 4 };

describe('pizza: only the special days', () => {
  it('the every-Friday school-lunch pizza is skipped', () => {
    const g = gateItem(item({ food: 'pizza' }), CTX);
    expect(g).toEqual({ ok: false, reason: "only special pizza days count" });
  });
  it('a PTA Pizza Tuesday goes on the kiosk as a day note, on a regular school day', () => {
    const tues = item({ food: 'pizza', foodSpecial: true, date: '2027-01-19', label: 'PTA pizza day', evidence: 'New PTA Pizza Tuesday Dates: January 19, March 30, May 11' });
    expect(gateItem(tues, CTX)).toMatchObject({ ok: true, write: { oneoff: { id: 'mail-pta-pizza-day-2027-01-19', kind: 'note', date: '2027-01-19' } } });
  });
  it('special is about the pizza day itself, never about a half day', () => {
    expect(foodSkip(item({ food: 'pizza', foodSpecial: true }))).toBeNull();
    expect(foodSkip(item({ food: 'pizza', foodSpecial: false }))).not.toBeNull();
  });
});

describe('bagels: never', () => {
  it('a bagel day is skipped, special or not', () => {
    const g = gateItem(item({ food: 'bagels', foodSpecial: true, date: '2026-12-23', label: 'Bagel day' }), CTX);
    expect(g).toEqual({ ok: false, reason: "bagel day excluded by profile" });
  });
  it('the half day itself still goes on the kiosk', () => {
    const g = gateItem(item({ kind: 'early_dismissal', label: 'Half day', date: '2026-12-23' }), CTX);
    expect(g.ok).toBe(true);
  });
  it('a day that is not a food day is untouched by these rules', () => {
    expect(gateItem(item({ label: 'Picture day', evidence: 'Picture Day' }), CTX).ok).toBe(true);
  });
});

describe("the book fair: the school's range vs Child's class's day", () => {
  const ONEOFFS = ['2026-11-17', '2026-11-18', '2026-11-19'].map(d => note(`mail-book-fair-this-week-${d}`, d, 'Book fair this week'));
  const ENTRIES = kioskEntries(ONEOFFS, CTX.today);
  const teacher = item({ date: '2026-11-18', label: 'Book fair: bring money', evidence: 'Scholastic Book Fair: Next Wednesday, November 18th', classDay: true,
    sameAs: 'mail-book-fair-this-week-2026-11-18', notHisDays: ['mail-book-fair-this-week-2026-11-17', 'mail-book-fair-this-week-2026-11-19'] });

  it("his teacher's day replaces the school-wide entry, written as his class's day", () => {
    const p = planItem(teacher, CTX, ENTRIES);
    expect(p).toMatchObject({ act: 'write', write: { oneoff: { id: `${CLASS_PREFIX}book-fair-bring-money-2026-11-18` } }, replaces: { id: 'mail-book-fair-this-week-2026-11-18' } });
  });
  it('and the other school-wide days come off', () => {
    const keep = `${CLASS_PREFIX}book-fair-bring-money-2026-11-18`;
    expect(planNotHisDays(teacher, CTX, ENTRIES, keep).map(e => e.date)).toEqual(['2026-11-17', '2026-11-19']);
  });
  it('the other days come off even when the reader names none: they are the same write (one id per date)', () => {
    const afterReplace = ENTRIES.filter(e => e.id !== 'mail-book-fair-this-week-2026-11-18');
    const t = { ...teacher, notHisDays: [] };
    expect(planNotHisDays(t, CTX, afterReplace, 'keep').map(e => e.date)).toEqual(['2026-11-17', '2026-11-19']);
  });
  it('a same-write sibling is only an exact date suffix of the same id', () => {
    expect(sameWriteDays('mail-book-fair-this-week-2026-11-18', kioskEntries([...ONEOFFS, note('mail-book-fair-this-week-extra-2026-11-17', '2026-11-17', 'x')], CTX.today)).map(e => e.id))
      .toEqual(['mail-book-fair-this-week-2026-11-17', 'mail-book-fair-this-week-2026-11-19']);
    expect(sameWriteDays('n-wear-green-2026-11-13', ENTRIES)).toEqual([]);
  });
  it('a later school-wide email never moves or doubles his class day', () => {
    const after = kioskEntries([note(`${CLASS_PREFIX}book-fair-2026-11-18`, '2026-11-18', 'Book fair')], CTX.today);
    expect(after[0].classDay).toBe(true);
    const pta17 = item({ date: '2026-11-17', label: 'Book fair', evidence: 'Dates: November 17, 18 & 19', sameAs: `${CLASS_PREFIX}book-fair-2026-11-18` });
    expect(planItem(pta17, CTX, after)).toMatchObject({ act: 'skip', outcome: { reason: 'Child\'s class goes on Wed Nov 18 ("Book fair")' } });
    const pta18 = item({ date: '2026-11-18', label: 'Book fair', evidence: 'Dates: November 17, 18 & 19', sameAs: `${CLASS_PREFIX}book-fair-2026-11-18` });
    expect(planItem(pta18, CTX, after).act).toBe('skip');
  });
  it('the reader is shown which entries are his class\'s day', () => {
    const after = kioskEntries([note(`${CLASS_PREFIX}book-fair-2026-11-18`, '2026-11-18', 'Book fair')], CTX.today);
    expect(kioskLines(after)).toContain('"Book fair" (Child\'s class\'s day)');
  });
  it("not_his_days never removes Operator's own entries, his class day, or anything for a school-wide item", () => {
    const mixed = kioskEntries([...ONEOFFS, note('n-book-fair-2026-11-19', '2026-11-19', 'Book fair'), note(`${CLASS_PREFIX}x-2026-11-17`, '2026-11-17', 'x')], CTX.today);
    const t = { ...teacher, sameAs: undefined, notHisDays: ['n-book-fair-2026-11-19', `${CLASS_PREFIX}x-2026-11-17`, 'mail-book-fair-this-week-2026-11-17'] };
    expect(planNotHisDays(t, CTX, mixed, 'keep').map(e => e.id)).toEqual(['mail-book-fair-this-week-2026-11-17']);
    expect(planNotHisDays({ ...t, classDay: false }, CTX, mixed, 'keep')).toEqual([]);
  });
  it("his grade's row in a grade-by-grade schedule counts as his class's day; other grades are skipped", () => {
    expect(isClassDay(item({ audience: 'grades', grades: [3, 4] }), 4)).toBe(true);
    expect(gateItem(item({ audience: 'grades', grades: [5], label: 'Book fair' }), CTX)).toMatchObject({ ok: false });
  });
});
describe("the Holiday Boutique: the school's other day never goes on after his class's day is known", () => {
  const CLASS = `${CLASS_PREFIX}holiday-bazaar-with-class-2026-12-02`;
  const ENTRIES = kioskEntries([note(CLASS, '2026-12-02', 'Holiday bazaar with class')], CTX.today);
  const dec1 = item({ date: '2026-12-01', label: 'Holiday Boutique (Dec 1-2)', evidence: 'Holiday Boutique Dec 1-2', event: 'holiday boutique' });
  const dec2 = item({ date: '2026-12-02', label: 'Holiday boutique with class', evidence: '4-Maple: Wednesday', event: 'holiday boutique', sameAs: CLASS });

  it('a day matched to his class entry makes that event\'s class day known for the whole email', () => {
    expect(classDaysOf([dec1, dec2], ENTRIES, 4).get('holiday boutique')).toEqual({ date: '2026-12-02', label: 'Holiday bazaar with class' });
  });
  it('the school-wide Tue Dec 1 is skipped as not his day', () => {
    const ctx = { ...CTX, classDays: classDaysOf([dec1, dec2], ENTRIES, 4) };
    expect(planItem(dec1, ctx, ENTRIES)).toMatchObject({ act: 'skip', outcome: { reason: 'Child\'s class goes on Wed Dec 2 ("Holiday bazaar with class")' } });
    expect(planItem(dec2, ctx, ENTRIES).act).toBe('skip');
  });
  it('a class_day item in the same email works the same way, before anything is on the kiosk', () => {
    const teacher = { ...dec2, sameAs: undefined, classDay: true };
    const ctx = { ...CTX, classDays: classDaysOf([dec1, teacher], [], 4) };
    expect(planItem(dec1, ctx, []).act).toBe('skip');
    expect(planItem(teacher, ctx, []).act).toBe('write');
  });
  it('an older email\'s school-wide Dec 1 entry comes off when a later email matches it beside his class\'s day', () => {
    const OLD = 'mail-holiday-boutique-dec-1-2-2026-12-01';
    const entries = kioskEntries([note(CLASS, '2026-12-02', 'Holiday bazaar with class'), note(OLD, '2026-12-01', 'Holiday Boutique (Dec 1-2)')], CTX.today);
    const items = [{ ...dec1, sameAs: OLD }, dec2];
    const ctx = { ...CTX, classDays: classDaysOf(items, entries, 4) };
    expect(planStrayDays(items, ctx, entries).map(e => e.id)).toEqual([OLD]);
  });
  it("never removes his class's day or Operator's own entry, and different events are left alone", () => {
    const OPERATOR = 'n-boutique-2026-12-01';
    const entries = kioskEntries([note(CLASS, '2026-12-02', 'Holiday bazaar with class'), note(OPERATOR, '2026-12-01', 'Boutique')], CTX.today);
    const items = [{ ...dec1, sameAs: OPERATOR }, dec2, item({ date: '2026-12-01', label: 'Wear red', event: 'spirit day' })];
    const ctx = { ...CTX, classDays: classDaysOf(items, entries, 4) };
    expect(planStrayDays(items, ctx, entries)).toEqual([]);
    expect(planItem(items[2], ctx, entries).act).toBe('write');
  });
  it('an item with no event name is judged on its own, as before', () => {
    const ctx = { ...CTX, classDays: classDaysOf([dec1, dec2], ENTRIES, 4) };
    expect(planItem({ ...dec1, event: undefined }, ctx, ENTRIES).act).toBe('write');
  });
});

describe('the reader\'s reason', () => {
  it('a filler word is recorded as no reason, never stored as one', () => {
    for (const r of ['placeholder', 'Placeholder', ' TBD ', 'n/a', '', '...']) expect(realReason(r)).toBe(NO_REASON);
    expect(realReason('PTA update about the Holiday Boutique.')).toBe('PTA update about the Holiday Boutique.');
  });
});

describe('the reader\'s answer', () => {
  it('carries food_special and event_name, grouped by a normalized name', () => {
    const x = parseExtraction([{ type: 'tool_use', name: EXTRACT_TOOL.name, input: { reason: 'placeholder', items: [
      { date: '2027-01-19', kind: 'event', label: 'PTA pizza day', audience: 'all', evidence: 'e', food: 'pizza', food_special: true, event_name: ' PTA  Pizza Tuesday ' },
      { date: '2026-11-20', kind: 'event', label: 'Pizza day', audience: 'all', evidence: 'e', food: 'pizza', food_special: false },
    ] } }]);
    expect(x.items[0]).toMatchObject({ foodSpecial: true, event: 'pta pizza tuesday' });
    expect(x.items[1]).not.toHaveProperty('foodSpecial');
    expect(x.items[1]).not.toHaveProperty('event');
    expect(x.reason).toBe(NO_REASON);
  });
  it('food_special is required; event_name is optional and never named like a kind', () => {
    const items = (EXTRACT_TOOL.input_schema as any).properties.items.items;
    expect(items.required).toContain('food_special');
    expect(items.required).not.toContain('event_name');
    expect(items.properties).not.toHaveProperty('event');
    expect(items.properties).toHaveProperty('event_name');
  });
  it('a same_as that names no kiosk entry is dropped and reported, so the item counts as new', () => {
    const entries = kioskEntries([note('mail-book-fair-2026-11-18', '2026-11-18', 'Book fair')], CTX.today);
    const { items, slips } = knownSameAs([
      item({ sameAs: 'mail-book-fair-2026-11-18' }), item({ sameAs: 'ALREADY_UNKNOWN' }), item({ sameAs: 'event' }), item({}),
    ], entries);
    expect(items.map(i => i.sameAs)).toEqual(['mail-book-fair-2026-11-18', undefined, undefined, undefined]);
    expect(slips).toEqual(['ALREADY_UNKNOWN', 'event']);
  });
  it('carries food, class_day and not_his_days; anything else is dropped', () => {
    const x = parseExtraction([{ type: 'tool_use', name: EXTRACT_TOOL.name, input: { reason: 'r', items: [
      { date: '2026-11-20', kind: 'event', label: 'Pizza day', audience: 'all', evidence: 'e', food: 'pizza' },
      { date: '2026-11-18', kind: 'event', label: 'Book fair', audience: 'all', evidence: 'e', class_day: true, not_his_days: ['a', ' b ', ''] },
      { date: '2026-11-18', kind: 'event', label: 'Thing', audience: 'all', evidence: 'e', food: 'tacos', class_day: 'yes' },
      { date: '2026-11-18', kind: 'event', label: 'Picture day', audience: 'all', evidence: 'e', food: 'none', class_day: false, not_his_days: [] },
    ] } }]);
    expect(x.items[0].food).toBe('pizza');
    expect(x.items[1]).toMatchObject({ classDay: true, notHisDays: ['a', 'b'] });
    expect(x.items[2].food).toBeUndefined();
    expect(x.items[2].classDay).toBeUndefined();
    expect(x.items[3]).not.toHaveProperty('food');
    expect(x.items[3]).not.toHaveProperty('notHisDays');
  });
  it('food, class_day and not_his_days are required, so the reader answers them for every item', () => {
    const req = (EXTRACT_TOOL.input_schema as any).properties.items.items.required;
    expect(req).toEqual(expect.arrayContaining(['food', 'class_day', 'not_his_days']));
  });
  it('the tool stays strict', () => {
    expect(strictToolProblems(EXTRACT_TOOL as any)).toEqual([]);
  });
});

describe('a date the reader put in the wrong year', () => {
  it('months before the send date is next year', () => {
    expect(yearAfterSend('2026-01-19', '2026-11-09')).toBe('2027-01-19');
    expect(yearAfterSend('2026-05-11', '2026-11-09')).toBe('2027-05-11');
  });
  it('a date near or after the send date is left alone (a late reminder, or this year)', () => {
    expect(yearAfterSend('2026-11-02', '2026-11-09')).toBe('2026-11-02');
    expect(yearAfterSend('2026-09-20', '2026-11-09')).toBe('2026-09-20');
    expect(yearAfterSend('2027-01-19', '2026-11-09')).toBe('2027-01-19');
  });
  it('leaves a date that is not a date alone', () => {
    expect(yearAfterSend('soon', '2026-11-09')).toBe('soon');
  });
});
