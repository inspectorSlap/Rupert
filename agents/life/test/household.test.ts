// The household: the child's day from Otto, labelled from Otto's own data, its block on the morning card, and the same-day
// check. A routine day sends nothing; a change made on the kiosk is pushed once; one Life made is not, since its writer
// already said so; and nothing is checked before the morning card's read or once the class has started.
// Otto is played at the Exchange command: two classes, Tuesday and Thursday 16:00, with a makeup on Saturday 11:00.
import './fixtures/profile';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Json = Record<string, any>;
const otto = vi.hoisted(() => ({ revision: 8, source: {} as Record<string, any>, sent: [] as string[], pushes: [] as Json[] }));
const fake = vi.hoisted(() => ({ current: null as any }));

vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});
vi.mock('../src/otto/in-use', () => ({ ottoInUse: async () => true }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(async (d: any) => { otto.pushes.push(d); }) }));

const CHESS = (id: string, day: number) => ({
  id, label: 'Chess', kind: 'sport', tag: 'chess', duration: 60, at: '16:00', recur: { days: [day] },
  prep: { travelBuffer: 30, prepBuffer: 15 }, makeup: { day: 6, at: '11:00' },
});
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const weekStart = (date: string) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return d.toISOString().slice(0, 10); };

/** Otto's compile, as far as Child's fixed items go. */
function compile(date: string): Json[] {
  const s = otto.source, w = weekday(date);
  const ones = (s.oneoffs ?? []).filter((o: Json) => o.date === date && o.kind !== 'note');
  const ops = ones.flatMap((o: Json) => o.ops ?? []);
  const phases: Json[] = [];
  if (w >= 1 && w <= 5) {
    const adj = ops.find((e: Json) => e.op === 'adjustSchool');
    phases.push({ id: 'school', label: 'School', kind: 'school', start: '08:30', end: adj?.end ?? '15:00', hard: true });
  }
  for (const f of s.fixtures ?? []) {
    const week = (s.occurrences ?? []).filter((o: Json) => o.fixtureId === f.id && weekStart(o.date) === weekStart(date));
    const here = week.find((o: Json) => o.date === date);
    const movedAway = week.some((o: Json) => o.date !== date && !o.skip);
    const cancelled = ops.some((e: Json) => e.op === 'cancel' && (e.target?.id === f.id || e.target?.tag === f.tag)) || here?.skip;
    const on = here ? !here.skip : f.recur.days.includes(w) && !movedAway;
    if (!on || cancelled) continue;
    const start = here?.at ?? f.at;
    const end = `${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}${start.slice(2)}`;
    phases.push({ id: f.id, label: f.label, kind: f.kind, start, end, hard: true, canMakeup: !!f.makeup && f.recur.days.includes(w), travelBuffer: f.prep.travelBuffer, prepBuffer: f.prep.prepBuffer });
  }
  phases.push({ id: 'dinner', label: 'Dinner', kind: 'dinner', start: '19:05', end: '19:50' });
  return phases;
}

vi.mock('../src/exchange/se-client', () => ({
  sendCommand: vi.fn(async (_type: string, payload: { op: string; body?: any }) => {
    const { op, body } = payload;
    otto.sent.push(op);
    if (op === 'getSchedule') return { commandId: 'c', reply: { ok: true, ...structuredClone(otto.source), revision: otto.revision } };
    if (op === 'previewDay') return { commandId: 'c', reply: { ok: true, date: body.date, phases: compile(body.date), flags: [], revision: otto.revision } };
    if (op === 'setSchedule') {
      const { expectedRevision, ...patch } = body;
      if (expectedRevision !== otto.revision) return { commandId: 'c', reply: { ok: false, code: 'aborted', error: 'stale' } };
      Object.assign(otto.source, structuredClone(patch));
      otto.revision += 1;
      return { commandId: 'c', reply: { ok: true, wrote: Object.keys(patch), revision: otto.revision } };
    }
    throw new Error(`unexpected op ${op}`);
  }),
}));

import { childDay, itemChanges } from '../src/household/child-day';
import { pastClasses, formatChildDay, etInstant } from '../src/household/brief-block';
import { checkReason, householdPushes, runHouseholdCheck } from '../src/household/check';
import { refreshHouseholdForBrief } from '../src/signals/household';
import { SignalReader } from '../src/signals/reader';
import { getOttoSchedule, setOttoSchedule } from '../src/otto/admin-client';
import { flush } from '../src/platform/flush-context';
import { dryRunDay } from '../src/household/state';
import { COL } from '../src/firestore/collections';

const TUE = '2026-12-08', SAT = '2026-12-12';
const at = (date: string, hhmm: string) => new Date(etInstant(date, hhmm));
const seed = () => {
  otto.revision = 8;
  otto.source = {
    fixtures: [CHESS('chess-tue', 2), CHESS('chess-thu', 4)], occurrences: [],
    oneoffs: [{ id: 'mail-book-fair-tuesday-2026-12-08', date: TUE, kind: 'note', scope: 'day', label: 'Book fair Tuesday', ops: [] }],
  };
};
const day = (date: string) => childDay(date, { revision: otto.revision, phases: compile(date) }, otto.source);

describe("Child's day, labelled from Otto's own data", () => {
  beforeEach(seed);

  it('a routine Tuesday: school and chess as usual, when he leaves, and that the kiosk can move the class', () => {
    const d = day(TUE);
    expect(d.items.map(i => [i.id, i.status, i.start, i.leaveAt, i.movable])).toEqual([
      ['school', 'as-usual', '08:30', null, false],
      ['chess-tue', 'as-usual', '16:00', '15:30', true],
    ]);
    expect(d.items[1].usual).toBe('Tue 4:00 PM');
    expect(d.reminders).toEqual(['Book fair Tuesday']);
    expect(d.fixtures.map(f => `${f.id} ${f.days.join(',')} ${f.at} makeup ${f.makeup}`)).toEqual(['chess-tue Tue 16:00 makeup Sat 11:00', 'chess-thu Thu 16:00 makeup Sat 11:00']);
  });

  it('the kiosk makeup move: off Tuesday, moved to Saturday; Saturday says it moved there', () => {
    otto.source.occurrences = [{ fixtureId: 'chess-tue', date: SAT, at: '11:00' }];
    expect(day(TUE).items.find(i => i.id === 'chess-tue')).toMatchObject({ status: 'moved-away', start: null, note: 'moved to Sat Dec 12 11:00 AM' });
    expect(day(SAT).items).toEqual([expect.objectContaining({ id: 'chess-tue', status: 'moved-here', start: '11:00', note: 'moved here from its usual Tue 4:00 PM' })]);
  });

  it('a cancelled class, a new time and a half day each say so', () => {
    otto.source.oneoffs.push({ id: 'coach-out', date: TUE, label: 'Coach away', ops: [{ op: 'cancel', target: { id: 'chess-tue' } }] });
    expect(day(TUE).items.find(i => i.id === 'chess-tue')).toMatchObject({ status: 'cancelled', note: 'Coach away' });
    otto.source.oneoffs.pop();
    otto.source.occurrences = [{ fixtureId: 'chess-tue', date: TUE, at: '17:00' }];
    expect(day(TUE).items.find(i => i.id === 'chess-tue')).toMatchObject({ status: 'new-time', start: '17:00', note: 'at 5:00 PM instead of 4:00 PM' });
    otto.source.occurrences = [];
    otto.source.oneoffs.push({ id: 'half-day', date: TUE, label: 'Half day', ops: [{ op: 'adjustSchool', end: '13:00' }] });
    expect(day(TUE).items.find(i => i.id === 'school')).toMatchObject({ status: 'changed', end: '13:00', note: 'Half day' });
  });

  it('two reads of a routine day differ in nothing; a moved class is one change, in words', () => {
    const before = day(TUE);
    expect(itemChanges(before, day(TUE), 'today')).toEqual([]);
    otto.source.occurrences = [{ fixtureId: 'chess-tue', date: SAT, at: '11:00' }];
    expect(itemChanges(before, day(TUE), 'today')).toEqual([{ itemId: 'chess-tue', text: "Child's Chess today (4:00 PM) moved to Sat Dec 12 11:00 AM." }]);
  });
});

describe('the morning card: his past classes against the operator\'s stops, facts only', () => {
  beforeEach(seed);

  it('lists each past class date with the stops that overlap it, from when he leaves to when it ends', () => {
    const today = day('2026-12-10');   // Thursday
    const stops = [
      { arrivedAt: at(TUE, '15:41').toISOString(), leftAt: at(TUE, '17:07').toISOString(), placeName: 'Lakeview Hall', placeSource: 'confirmed' as const },
      { arrivedAt: at(TUE, '09:00').toISOString(), leftAt: at(TUE, '10:00').toISOString(), placeName: 'Coffee', placeSource: 'confirmed' as const },
    ];
    const past = pastClasses('2026-12-10', today, null, [], stops, 7);
    expect(past.map(p => [p.date, p.label, p.recorded, p.stops])).toEqual([
      [TUE, 'Chess', false, ['Lakeview Hall 3:41 PM–5:07 PM']],
      ['2026-12-03', 'Chess', false, []],
    ]);
    const block = formatChildDay('Thursday Dec 10', 'Friday Dec 11', { date: '2026-12-10', child: today, changes: [] }, null, past, [{ id: 'n1', text: 'Sam drives Thursdays', addedAt: '2026-12-10T12:00:00Z' }]);
    expect(block).toContain('- Chess 4:00 PM–5:00 PM (leaves 3:30 PM): as usual; weekly Thu 4:00 PM');
    expect(block).toContain('- Tue Dec 8 Chess 4:00 PM–5:00 PM [usual time; that day was not recorded]: Lakeview Hall 3:41 PM–5:07 PM');
    expect(block).toContain('- Thu Dec 3 Chess 4:00 PM–5:00 PM [usual time; that day was not recorded]: no stop of yours (home or moving)');
    expect(block).toContain('- Sam drives Thursdays (2026-12-10)');
    expect(block).not.toMatch(/\d+ of \d+|primary|usually drives/);   // facts only: no count, no verdict
  });
});

describe('the same-day check (option B)', () => {
  beforeEach(() => { seed(); fake.current.db._store.clear(); otto.sent = []; otto.pushes = []; });

  const wake = async () => { await refreshHouseholdForBrief(TUE, '2026-12-09'); otto.sent = []; };

  it('is not checked before the morning card has read the day, nor once his class has started', async () => {
    expect(await runHouseholdCheck(at(TUE, '06:00'))).toMatchObject({ checked: false, reason: 'no read of today yet' });
    await wake();
    expect(await runHouseholdCheck(at(TUE, '16:05'))).toMatchObject({ checked: false, reason: 'no class the kiosk can move is still ahead today' });
    expect(otto.sent).toEqual([]);
    expect(checkReason(null, '10:00').check).toBe(false);
  });

  it('a routine day sends no push, and costs one previewDay per check', async () => {
    await wake();
    for (const t of ['10:00', '10:15', '15:45']) expect(await runHouseholdCheck(at(TUE, t))).toMatchObject({ checked: true, pushed: 0 });
    expect(otto.sent).toEqual(['previewDay', 'previewDay', 'previewDay']);
    expect(otto.pushes).toEqual([]);
  });

  it("Otto's nightly prune (a revision bump that changes nothing today) sends nothing", async () => {
    await wake();
    otto.source.oneoffs = [];   // yesterday's entries pruned
    otto.revision += 1;
    expect(await runHouseholdCheck(at(TUE, '10:00'))).toMatchObject({ checked: true, pushed: 0 });
  });

  it('a class moved on the kiosk is pushed once, then the checks stop (nothing movable is left ahead)', async () => {
    await wake();
    otto.source.occurrences = [{ fixtureId: 'chess-tue', date: SAT, at: '11:00' }];
    otto.revision += 1;
    expect(await runHouseholdCheck(at(TUE, '15:30'))).toMatchObject({ checked: true, pushed: 1 });
    expect(otto.pushes).toEqual([expect.objectContaining({ source: 'household', cardKey: `household-${TUE}-chess-tue`, title: "Child's day changed",
      body: "Child's Chess today (4:00 PM) moved to Sat Dec 12 11:00 AM.", madeBy: expect.objectContaining({ kind: 'code' }) })]);
    expect((await SignalReader.day('household', TUE))!.value.changes).toEqual([expect.objectContaining({ by: 'otto', itemId: 'chess-tue' })]);
    expect(await runHouseholdCheck(at(TUE, '15:45'))).toMatchObject({ checked: false, pushed: 0 });
    expect(otto.pushes).toHaveLength(1);
  });

  it('a class cancelled by anyone but Life is pushed', async () => {
    await wake();
    otto.source.oneoffs.push({ id: 'coach-out', date: TUE, label: 'Coach away', ops: [{ op: 'cancel', target: { id: 'chess-tue' } }] });
    otto.revision += 1;
    await runHouseholdCheck(at(TUE, '12:00'));
    expect(otto.pushes.map(p => p.body)).toEqual(["Child's Chess today (4:00 PM) is off: Coach away."]);
  });

  it('a class Life cancelled (its own write, which already told the operator) is recorded as Life\'s and never pushed here', async () => {
    await wake();
    const s = await getOttoSchedule();
    await setOttoSchedule({ oneoffs: [...s.oneoffs!, { id: 'cal-cancel', date: TUE, label: 'No chess', ops: [{ op: 'cancel', target: { id: 'chess-tue' } }] }], expectedRevision: s.revision });
    expect((await fake.current.db.collection(COL.householdState).doc('otto-life-write').get()).data()).toMatchObject({ revision: 9 });
    otto.sent = [];
    // The class is gone from today, so nothing movable is left: the next check doesn't read Otto at all.
    // Read it the way the next morning's card would, as a check would on a day something is still ahead:
    const { readChildDays } = await import('../src/ingest/household');
    const [r] = await readChildDays([TUE], { quick: true, now: at(TUE, '12:00') });
    expect(r.newChanges).toEqual([expect.objectContaining({ by: 'life', itemId: 'chess-tue' })]);
    expect(householdPushes(TUE, r.newChanges)).toEqual([]);
    expect(otto.pushes).toEqual([]);
  });
});

describe('a dry run (the brief replay) publishes nothing and keeps the day for its own gather', () => {
  beforeEach(() => { seed(); fake.current.db._store.clear(); });

  it('reads Otto, writes no raw or signal output, and the same run reads the day back', async () => {
    const run = await flush.run('household-dry', async () => {
      await refreshHouseholdForBrief(TUE, '2026-12-09');
      return dryRunDay(TUE);
    });
    expect(run.result?.child.items.map(i => i.id)).toEqual(['school', 'chess-tue']);
    expect(run.result?.wakeReadAt).toBeTruthy();
    expect(await SignalReader.day('household', TUE)).toBeNull();
    expect(run.ctx.suppressed.map(s => s.seam)).toEqual(['household.publish', 'household.publish']);
  });
});
