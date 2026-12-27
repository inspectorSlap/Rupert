import { describe, it, expect } from 'vitest';
import { dayReminders, headlineEvents, heroToday } from '../src/lib/headline';
import type { Fixture, Occurrence, OneOff } from '../src/lib/scheduleV2/types';

// 2026-10-12 is a Monday (Sept 22 2026 is a Tuesday per scheduleV2.test; +20 days = Mon).
const MON = new Date(2026, 9, 12);
const soccer: Fixture = {
  id: 'soccer-practice', label: 'Soccer practice', kind: 'sport', tag: 'soccer',
  duration: 90, recur: { days: [3] }, at: '18:00',
};

describe('headlineEvents', () => {
  it('lists a recurring fixture as routine (not special), no hero today', () => {
    const ev = headlineEvents({ fixtures: [soccer], occurrences: [], oneoffs: [] }, MON);
    const wed = ev.find((e) => e.label === 'Soccer practice');
    expect([wed?.special, wed?.dayLabel, wed?.time]).toEqual([false, 'Wed', '18:00']);
    expect(heroToday(ev)).toBeNull();
  });

  it('a one-off today is special → the hero', () => {
    const oneoffs: OneOff[] = [{
      id: 'z', date: '2026-10-12', label: 'Zoo trip',
      ops: [{ op: 'insert', block: { id: 'zoo', label: 'Zoo', kind: 'rec', tag: 'activity', duration: 180, move: 'fixed', place: { at: '10:00' } } }],
    }];
    const hero = heroToday(headlineEvents({ fixtures: [soccer], occurrences: [], oneoffs }, MON));
    expect([hero?.label, hero?.special, hero?.time, hero?.daysAway]).toEqual(['Zoo trip', true, '10:00', 0]);
  });

  it('an occurrence retimes the fixture that day and marks it special (not double-counted)', () => {
    const occ: Occurrence[] = [{ fixtureId: 'soccer-practice', date: '2026-10-14', at: '17:00' }];
    const wed = headlineEvents({ fixtures: [soccer], occurrences: occ, oneoffs: [] }, MON).filter((e) => e.key === '2026-10-14');
    expect(wed).toHaveLength(1);
    expect([wed[0].label, wed[0].special, wed[0].time]).toEqual(['Soccer practice', true, '17:00']);
  });

  it('sorts soonest first', () => {
    const oneoffs: OneOff[] = [{ id: 'a', date: '2026-10-15', label: 'Dentist', ops: [] }];
    const ev = headlineEvents({ fixtures: [soccer], occurrences: [], oneoffs }, MON);
    expect(ev.map((e) => e.label)).toEqual(['Soccer practice', 'Dentist']); // Wed before Thu
  });

  it('strips a self-dated word from a label so the day prefix never doubles up', () => {
    // A reminder whose label bakes in "Today" — the "Tomorrow: Wear Green Today!" bug.
    const oneoffs: OneOff[] = [{ id: 'wg', date: '2026-10-15', label: 'Wear Green Today!', ops: [] }]; // Thu, 3 days out
    const wg = headlineEvents({ fixtures: [], occurrences: [], oneoffs }, MON).find((e) => e.key === '2026-10-15');
    expect(wg?.label).toBe('Wear Green'); // "Today!" stripped — the day prefix supplies the "when"
    expect(wg?.dayLabel).toBe('Thu'); // day indicator still present (future needs the day)
  });

  it('a NOTE one-off never enters the event lane (it belongs in the reminder lane)', () => {
    const oneoffs: OneOff[] = [{ id: 'wg', date: '2026-10-12', label: 'Wear green', kind: 'note', ops: [] }];
    const ev = headlineEvents({ fixtures: [soccer], occurrences: [], oneoffs }, MON);
    expect(ev.some((e) => e.label === 'Wear green')).toBe(false); // not a "coming up" event
    expect(ev.map((e) => e.label)).toEqual(['Soccer practice']); // the real event still lists
  });

  it('an empty week → no events, no hero', () => {
    expect(headlineEvents({ fixtures: [], occurrences: [], oneoffs: [] }, MON)).toEqual([]);
    expect(heroToday([])).toBeNull();
  });
});

describe('dayReminders', () => {
  const note = (id: string, date: string, label: string, scope?: 'day' | 'week'): OneOff => ({
    id, date, label, kind: 'note', ...(scope ? { scope } : {}), ops: [],
  });

  it("today's day-note is active now (prominent, no day word needed)", () => {
    const r = dayReminders({ oneoffs: [note('wg', '2026-10-12', 'Wear green')] }, MON);
    expect(r).toHaveLength(1);
    expect([r[0].today, r[0].scope, r[0].daysAway]).toEqual([true, 'day', 0]);
  });

  it('a week-note is active all week — even once the week has already started', () => {
    // Week note dated Sunday; today is the Monday inside it → still active.
    const r = dayReminders({ oneoffs: [note('sw', '2026-10-11', 'Spirit Week', 'week')] }, MON);
    expect([r[0].today, r[0].scope]).toEqual([true, 'week']);
    expect(r[0].daysAway).toBe(-1); // started yesterday, still running
  });

  it('an upcoming day-note carries its day and a cleaned label (no "Today!" clash)', () => {
    const r = dayReminders({ oneoffs: [note('wg2', '2026-10-15', 'Wear Green Today!')] }, MON);
    expect([r[0].today, r[0].dayLabel, r[0].daysAway, r[0].label]).toEqual([false, 'Thu', 3, 'Wear Green']);
  });

  it('drops past notes and ones beyond the 7-day horizon', () => {
    const r = dayReminders({ oneoffs: [
      note('past', '2026-10-10', 'Pajama day'),   // 2 days ago → gone
      note('far', '2026-10-25', 'Field trip'),    // 13 days out → beyond horizon
    ] }, MON);
    expect(r).toEqual([]);
  });

  it('sorts active-today reminders ahead of upcoming ones', () => {
    const r = dayReminders({ oneoffs: [
      note('soon', '2026-10-15', 'Wear green'),   // Thu, upcoming
      note('now', '2026-10-12', 'Picture day'),   // today, active
    ] }, MON);
    expect(r.map((x) => x.id)).toEqual(['now', 'soon']);
  });

  it('ignores event one-offs and an empty/absent schedule', () => {
    const event: OneOff = { id: 'e', date: '2026-10-12', label: 'Dentist', ops: [] }; // no kind → event
    expect(dayReminders({ oneoffs: [event] }, MON)).toEqual([]);
    expect(dayReminders(null, MON)).toEqual([]);
  });
});

describe('weeks are Sun–Sat, not 7-day runs', () => {
  const THU = new Date(2026, 10, 12); // Thu Nov 12 2026
  const fair: OneOff = { id: 'fair', date: '2026-11-18', label: 'Book fair with class', kind: 'note', scope: 'day', ops: [] } as OneOff;

  it("next Wednesday's book fair reads 'Next Wed' on a Thursday, never plain 'Wed'", () => {
    const [r] = dayReminders({ oneoffs: [fair] }, THU);
    expect([r.today, r.dayLabel]).toEqual([false, 'Next Wed']);
  });

  it('a day later this week keeps its bare weekday; Sunday is already next week', () => {
    const sat: OneOff = { ...fair, id: 'sat', date: '2026-11-14' } as OneOff;
    const sun: OneOff = { ...fair, id: 'sun', date: '2026-11-15' } as OneOff;
    const r = dayReminders({ oneoffs: [sat, sun] }, THU);
    expect(r.map((x) => x.dayLabel)).toEqual(['Sat', 'Next Sun']);
  });

  it('the headline strip labels next-week events the same way', () => {
    const ev = headlineEvents({ fixtures: [soccer], occurrences: [], oneoffs: [] }, THU);
    expect(ev.find((e) => e.label === 'Soccer practice')?.dayLabel).toBe('Next Wed');
  });

  it("a week-note is THIS WEEK only inside its own Sun–Sat week", () => {
    const spirit: OneOff = { id: 'sp', date: '2026-11-09', label: 'Spirit week', kind: 'note', scope: 'week', ops: [] } as OneOff; // Mon
    expect(dayReminders({ oneoffs: [spirit] }, THU)[0].today).toBe(true); // Thu, same week
    expect(dayReminders({ oneoffs: [spirit] }, new Date(2026, 10, 15))).toEqual([]); // Sun: a new week (old rule ran to Sun)
  });
});
