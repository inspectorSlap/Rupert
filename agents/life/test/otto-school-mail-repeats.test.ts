import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  kioskEntries, kioskLines, planItem, planCancels, parseExtraction, composePush, EXTRACT_TOOL,
  type SchoolItem,
} from '../src/otto/school-mail-interpret';
import type { OneOff } from '../src/otto/schedule-ops-v2';

const CTX = { today: '2026-11-08', grade: 4 };
const note = (id: string, date: string, label: string): OneOff => ({ id, date, label, source: 'manual', kind: 'note', scope: 'day', ops: [] });
const item = (o: Partial<SchoolItem>): SchoolItem => ({ date: '2026-11-17', kind: 'event', label: 'Book fair', audience: 'all', evidence: 'Book fair 11/17-11/19', ...o });
const ONEOFFS: OneOff[] = [
  note('mail-book-fair-this-week-2026-11-17', '2026-11-17', 'Book fair this week'),
  note('mail-book-fair-this-week-2026-11-18', '2026-11-18', 'Book fair this week'),
  { id: 'mail-day-off-2026-11-26', date: '2026-11-26', label: 'Thanksgiving', source: 'manual', ops: [{ op: 'setFrame', frame: 'open' }] },
  note('n-wear-green-2026-11-13', '2026-11-13', 'Wear green'),
  { id: 'jujitsu-moved-2026-11-12', date: '2026-11-12', label: 'Jujitsu', source: 'manual', ops: [{ op: 'insert', block: {} as any }] },
  note('mail-old-2026-11-01', '2026-11-01', 'Past thing'),
];
const ENTRIES = kioskEntries(ONEOFFS, CTX.today);

describe('what the reader is shown', () => {
  it('upcoming school-mail entries and every day note, oldest first; not past ones, not other one-offs', () => {
    expect(ENTRIES.map(e => [e.id, e.what, e.fromMail])).toEqual([
      ['n-wear-green-2026-11-13', 'note', false],
      ['mail-book-fair-this-week-2026-11-17', 'note', true],
      ['mail-book-fair-this-week-2026-11-18', 'note', true],
      ['mail-day-off-2026-11-26', 'no school', true],
    ]);
  });
  it('lists each with its id, day, kind and label, and marks Operator\'s own', () => {
    const t = kioskLines(ENTRIES);
    expect(t).toContain('- id: mail-book-fair-this-week-2026-11-17 | Tue Nov 17 (2026-11-17) | note | "Book fair this week"');
    expect(t).toContain('"Wear green" (added by Operator)');
    expect(kioskLines([])).toBe('(nothing yet)');
  });
});

describe('repeats are skipped', () => {
  it('the same thing on the same day, worded differently, is not added again', () => {
    const p = planItem(item({ label: 'Book Fair!', sameAs: 'mail-book-fair-this-week-2026-11-17' }), CTX, ENTRIES);
    expect(p).toMatchObject({ act: 'skip', outcome: { outcome: 'skipped', reason: 'already on the kiosk as "Book fair this week" (mail-book-fair-this-week-2026-11-17)' } });
  });
  it('a repeat the reader did not mark, but with the very same id, is still skipped', () => {
    const p = planItem(item({ label: 'Book fair this week', date: '2026-11-18' }), CTX, ENTRIES);
    expect(p.act).toBe('skip');
  });
  it('a repeated no-school day is skipped, not written and announced again', () => {
    const p = planItem(item({ kind: 'no_school', label: 'No school', date: '2026-11-26', sameAs: 'mail-day-off-2026-11-26' }), CTX, ENTRIES);
    expect(p.act).toBe('skip');
  });
  it('a different thing on a day that already has an entry is added', () => {
    const p = planItem(item({ label: 'Picture day', date: '2026-11-17' }), CTX, ENTRIES);
    expect(p).toMatchObject({ act: 'write', write: { oneoff: { id: 'mail-picture-day-2026-11-17' } } });
    expect(p.act === 'write' && p.replaces).toBeUndefined();
  });
  it('a same_as that names nothing on the kiosk is ignored, and the item is added', () => {
    const p = planItem(item({ label: 'Pajama day', date: '2026-11-20', sameAs: 'mail-made-up' }), CTX, ENTRIES);
    expect(p.act === 'write' && p.replaces).toBeUndefined();
  });
});

describe('changes are applied', () => {
  it('a new date moves the entry: the old one is replaced', () => {
    const p = planItem(item({ label: 'Book fair', date: '2026-11-19', sameAs: 'mail-book-fair-this-week-2026-11-18' }), CTX, ENTRIES);
    expect(p.act).toBe('write');
    if (p.act !== 'write') return;
    expect(p.replaces?.id).toBe('mail-book-fair-this-week-2026-11-18');
    expect(p.write.oneoff.date).toBe('2026-11-19');
    expect(p.write.summary).toBe('Book fair, Thu Nov 19 (moved from Wed Nov 18)');
  });
  it('a no-school day that becomes a half day is replaced', () => {
    const p = planItem(item({ kind: 'early_dismissal', label: 'Half day', date: '2026-11-26', sameAs: 'mail-day-off-2026-11-26' }), CTX, ENTRIES);
    expect(p.act === 'write' && p.replaces?.id).toBe('mail-day-off-2026-11-26');
    expect(p.act === 'write' && p.write.summary).toContain('(was no school)');
  });
  it('Operator\'s own entry is never moved: the new date is added beside it', () => {
    const p = planItem(item({ kind: 'dress_up', label: 'Wear green', date: '2026-11-14', sameAs: 'n-wear-green-2026-11-13' }), CTX, ENTRIES);
    expect(p.act === 'write' && p.replaces).toBeUndefined();
    expect(p.act === 'write' && p.write.summary).toContain('your "Wear green" on Fri Nov 13 is left as is');
  });
  it('an item for another grade is still skipped, even if it matches an entry', () => {
    const p = planItem(item({ audience: 'grades', grades: [2], sameAs: 'mail-book-fair-this-week-2026-11-17' }), CTX, ENTRIES);
    expect(p).toMatchObject({ act: 'skip', outcome: { reason: "for grade 2, not Child's (4)" } });
  });
});

describe('cancellations', () => {
  it('removes a cancelled school-mail entry', () => {
    const { remove, skipped } = planCancels([{ id: 'mail-book-fair-this-week-2026-11-18', evidence: 'The book fair is cancelled Wednesday.' }], ENTRIES);
    expect(remove.map(e => e.id)).toEqual(['mail-book-fair-this-week-2026-11-18']);
    expect(skipped).toEqual([]);
  });
  it('never removes Operator\'s own entry, and says so', () => {
    const { remove, skipped } = planCancels([{ id: 'n-wear-green-2026-11-13', evidence: 'Green day is cancelled.' }], ENTRIES);
    expect(remove).toEqual([]);
    expect(skipped[0].reason).toContain('your own entry');
    expect(composePush('PTA update', skipped)?.body).toContain('The email cancels "Wear green", which you added; I left it for you.');
  });
  it('ignores a cancel that names nothing on the kiosk', () => {
    expect(planCancels([{ id: 'mail-nope', evidence: 'x' }], ENTRIES).remove).toEqual([]);
  });
  it('the push says what was taken off', () => {
    const p = composePush('Book fair update', [{ date: '2026-11-18', kind: 'cancel', label: 'Book fair this week', outcome: 'removed', reason: 'Book fair this week, 2026-11-18 (cancelled)' }]);
    expect(p?.body).toContain('Taken off the kiosk ✓: Book fair this week, 2026-11-18 (cancelled).');
  });
});

describe('the reader\'s answer', () => {
  const resp = (input: unknown) => [{ type: 'tool_use', name: EXTRACT_TOOL.name, input }];
  it('keeps same_as and cancelled', () => {
    const x = parseExtraction(resp({
      reason: 'Book fair reminder',
      items: [{ date: '2026-11-17', kind: 'event', label: 'Book fair', audience: 'all', evidence: 'Book fair next week', same_as: 'mail-book-fair-this-week-2026-11-17' }],
      cancelled: [{ id: 'mail-x', evidence: 'cancelled' }, { id: '', evidence: 'no id' }],
    }));
    expect(x.items[0].sameAs).toBe('mail-book-fair-this-week-2026-11-17');
    expect(x.cancelled).toEqual([{ id: 'mail-x', evidence: 'cancelled' }]);
  });
  it('no cancelled list is an empty one', () => {
    expect(parseExtraction(resp({ reason: 'x', items: [] })).cancelled).toEqual([]);
  });
});
