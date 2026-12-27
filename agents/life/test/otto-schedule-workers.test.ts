import './fixtures/profile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Json = Record<string, any>;
const otto = vi.hoisted(() => ({
  versioned: true,
  revision: 0,
  source: {} as Record<string, any>,
  config: {} as Record<string, any>,

  meanwhile: [] as ((source: Record<string, any>) => void)[],
  sent: [] as { op: string; body: any }[],
  pushes: [] as { title: string; body: string }[],
  ledger: new Map<string, any>(),
  events: [] as any[],
  proposal: {} as Record<string, any>,
  extraction: { items: [] as any[], cancelled: [] as any[], reason: '' },
}));

// A day as Otto compiles it: school, that weekday's activities unless this week moves or skips one, then the one-offs.
// Like Otto, a one-off cancel never touches a weekly activity.
function compile(date: string): Json[] {
  const today = (otto.source.oneoffs ?? []).filter((o: Json) => o.date === date);
  const ops = today.flatMap((o: Json) => (o.ops ?? []).map((op: Json) => ({ op, from: o.id })));
  const school = ops.find(({ op }: Json) => op.op === 'adjustSchool')?.op;
  const phases: Json[] = ops.some(({ op }: Json) => op.op === 'setFrame' && op.frame === 'open') ? [] : [{ id: 'school', label: 'School', kind: 'school', start: school?.start ?? '08:30', end: school?.end ?? '15:00' }];
  for (const { op, from } of ops) {
    if (op.op === 'insert') phases.push({ ...op.block, id: otto.versioned ? `${from}:${op.block.id}` : op.block.id, start: op.block.place?.at });
  }
  for (const f of otto.source.fixtures ?? []) {
    const week = (otto.source.occurrences ?? []).find((o: Json) => o.fixtureId === f.id && o.date === date);
    if (week ? !week.skip : f.recur.days.includes(new Date(`${date}T12:00:00Z`).getUTCDay())) phases.push({ id: f.id, label: f.label, kind: f.kind, start: week?.at ?? f.at });
  }
  return phases;
}

vi.mock('../src/exchange/se-client', () => ({
  sendCommand: vi.fn(async (_type: string, payload: { op: string; body?: any }) => {
    const { op, body } = payload;
    otto.sent.push({ op, body: structuredClone(body) });
    const rev = otto.versioned ? { revision: otto.revision } : {};
    if (op === 'getSchedule') return { commandId: 'c', reply: { ok: true, ...structuredClone(otto.source), ...rev } };
    if (op === 'previewDay') return { commandId: 'c', reply: { ok: true, date: body.date, phases: compile(body.date), flags: [], ...rev } };
    if (op === 'getConfig') return { commandId: 'c', reply: { ok: true, schedule: otto.config } };
    if (op === 'setConfig') { Object.assign(otto.config, body.schedule); return { commandId: 'c', reply: { ok: true, wrote: ['schedule'] } }; }
    if (op === 'setSchedule') {
      const other = otto.meanwhile.shift();
      if (other) { other(otto.source); otto.revision += 1; }
      const { expectedRevision, ...patch } = body;
      if (otto.versioned) {
        if (expectedRevision === undefined) return { commandId: 'c', reply: { ok: false, error: 'expectedRevision: Invalid input' } };
        if (expectedRevision !== otto.revision) return { commandId: 'c', reply: { ok: false, code: 'aborted', error: 'Schedule changed. Reload it and recompute the update.' } };
      }
      Object.assign(otto.source, structuredClone(patch));
      if (!otto.versioned) return { commandId: 'c', reply: { ok: true, wrote: Object.keys(patch) } };
      otto.revision += 1;
      return { commandId: 'c', reply: { ok: true, wrote: Object.keys(patch), revision: otto.revision } };
    }
    throw new Error(`unexpected op ${op}`);
  }),
}));

vi.mock('../src/firestore/admin', () => {
  // the two ledgers of what was put on the kiosk; anything else written is not looked at here
  const coll = (name: string) => ({
    get: async () => ({ docs: [...otto.ledger].map(([id, v]) => ({ id, data: () => v })) }),
    doc: (id: string) => ({ id, set: async (v: any) => { if (/links$/i.test(name)) otto.ledger.set(id, v); }, delete: async () => { otto.ledger.delete(id); } }),
    where: () => ({ get: async () => ({ empty: true, docs: [] }) }),
  });
  return {
    db: { collection: coll, getAll: async (...refs: { id: string }[]) => refs.map(r => ({ id: r.id, exists: otto.ledger.has(r.id) })) },
    admin: { firestore: { Timestamp: { now: () => 'now' }, FieldValue: { serverTimestamp: () => 'ts', arrayUnion: (...a: any[]) => a } } },
  };
});
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn(async (d: any) => { otto.pushes.push({ title: d.title, body: d.body }); }) }));
vi.mock('../src/platform/lens-call', () => ({
  lensCall: vi.fn(async (surface: string) => ({ content: [surface === 'life.otto-calendar-v1'
    ? { type: 'tool_use', name: 'propose_otto_op', input: otto.proposal }
    : { type: 'tool_use', name: 'extract_school_items', input: otto.extraction }] })),
}));
vi.mock('../src/signals/reader', () => ({
  SignalReader: { current: vi.fn(async (signal: string) => signal === 'calendar' ? { value: { events: otto.events } } : ({ value: { messages: [{ id: 'm1', from: 'PTA', fromAddr: 'pta@school.example.test', subject: 'Spirit day', sentAt: '2026-11-20T12:00:00Z', text: 'Wear green Friday.' }] } })) },
}));
vi.mock('../src/otto/in-use', () => ({ ottoInUse: async () => true }));
vi.mock('../src/otto/school-mail-settings', () => ({
  getSchoolMailSettings: vi.fn(async () => ({ enabled: true, senders: ['pta@school.example.test'], grade: '3', rules: '' })),
}));

import { runSchoolMailSync, undoSchoolMailEntry, readerSystem } from '../src/otto/school-mail-sync';
import { runOttoCalendarSync } from '../src/otto/calendar-sync';
import { changeFromApp, rebase } from '../src/otto/change';
import { dropOneOff, putOneOff, type EditRequest } from '../src/otto/edits';
import type { OneOff } from '../src/otto/schedule-ops-v2';
import { updateOttoSchedule, getOttoSchedule, OttoScheduleConflict, SCHEDULE_WRITE_ATTEMPTS } from '../src/otto/admin-client';

const NOW = new Date('2026-11-23T15:00:00Z');
const DATE = '2026-11-27';
const GREEN_ID = `mail-wear-green-${DATE}`;
const writes = () => otto.sent.filter(s => s.op === 'setSchedule');
const greenItem = { date: DATE, kind: 'dress_up', label: 'Wear green', audience: 'all', evidence: 'Wear green Friday.' };
const unrelated = (s: Json) => { s.oneoffs = [...(s.oneoffs ?? []), { id: `chat-note-hat-${s.oneoffs?.length ?? 0}`, date: '2026-11-30', label: 'Hat', kind: 'note', scope: 'day', ops: [] }]; };

beforeEach(() => {
  otto.versioned = true;
  otto.revision = 10;
  otto.source = { tz: 'America/New_York', baseline: {}, fixtures: [], occurrences: [], oneoffs: [] };
  otto.config = {};
  otto.meanwhile = [];
  otto.sent = [];
  otto.pushes = [];
  otto.ledger = new Map();
  otto.events = [];
  otto.extraction = { items: [greenItem], cancelled: [], reason: 'A spirit day: wear green Friday.' };
});

describe('school mail: a bounded targeted retry', () => {
  it("today's Otto: one write, no expectedRevision, applied", async () => {
    otto.versioned = false;
    const r = await runSchoolMailSync(NOW);
    expect(r).toMatchObject({ processed: 1, applied: 1, failed: 0 });
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).not.toHaveProperty('expectedRevision');
  });

  it('new Otto: a stale write re-reads and re-applies only its own note, keeping the edit that landed meanwhile', async () => {
    otto.meanwhile = [unrelated];
    const r = await runSchoolMailSync(NOW);
    expect(r).toMatchObject({ applied: 1, failed: 0 });
    expect(writes().map(w => w.body.expectedRevision)).toEqual([10, 11]);
    expect(otto.source.oneoffs.map((o: Json) => o.id)).toEqual(['chat-note-hat-0', GREEN_ID]);
    expect(otto.ledger.get('m1').outcomes[0]).toMatchObject({ outcome: 'applied', oneoffId: GREEN_ID });
  });

  it(`gives up after ${SCHEDULE_WRITE_ATTEMPTS} stale writes, saves nothing, logs it and says so in the push`, async () => {
    otto.meanwhile = [unrelated, unrelated, unrelated, unrelated];
    const r = await runSchoolMailSync(NOW);
    expect(r).toMatchObject({ applied: 0, failed: 1 });
    expect(writes()).toHaveLength(SCHEDULE_WRITE_ATTEMPTS);
    expect(otto.source.oneoffs.some((o: Json) => o.id === GREEN_ID)).toBe(false);
    expect(otto.ledger.get('m1').outcomes[0]).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('kept changing') });
    expect(otto.pushes.map(p => p.body).join('\n')).toContain('kept changing');
  });

  it("never overwrites its own entry when another edit changed it meanwhile", async () => {
    otto.meanwhile = [s => { s.oneoffs = [{ id: GREEN_ID, date: DATE, label: 'Wear blue', source: 'manual', kind: 'note', scope: 'day', ops: [] }]; }];
    const r = await runSchoolMailSync(NOW);
    expect(r).toMatchObject({ applied: 0, failed: 1 });
    expect(writes()).toHaveLength(1);
    expect(otto.source.oneoffs).toEqual([expect.objectContaining({ id: GREEN_ID, label: 'Wear blue' })]);
  });
});

describe('school mail undo: Operator (chat) vs the sync', () => {
  const entry = { id: GREEN_ID, date: DATE, label: 'Wear green', source: 'manual', kind: 'note', scope: 'day', ops: [] };

  it("from chat, a stale write is reported as the schedule changing under Operator, and never retried", async () => {
    otto.source.oneoffs = [entry];
    otto.meanwhile = [unrelated];
    const r = await undoSchoolMailEntry(GREEN_ID);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('schedule changed under him');
    expect(r.message).toContain('"Wear green" is still on');
    expect(writes()).toHaveLength(1);
    expect(otto.source.oneoffs.some((o: Json) => o.id === GREEN_ID)).toBe(true);
  });

  it('from the sync, a stale removal re-reads and removes only its entry', async () => {
    otto.source.oneoffs = [entry];
    otto.meanwhile = [unrelated];
    const r = await undoSchoolMailEntry(GREEN_ID, { background: true });
    expect(r.ok).toBe(true);
    expect(writes().map(w => w.body.expectedRevision)).toEqual([10, 11]);
    expect(otto.source.oneoffs.map((o: Json) => o.id)).toEqual(['chat-note-hat-1']);
  });

  it("today's Otto: one write with no revision, from chat or the sync", async () => {
    otto.versioned = false;
    otto.source.oneoffs = [entry];
    expect((await undoSchoolMailEntry(GREEN_ID)).ok).toBe(true);
    otto.source.oneoffs = [entry];
    expect((await undoSchoolMailEntry(GREEN_ID, { background: true })).ok).toBe(true);
    expect(writes().map(w => 'expectedRevision' in w.body)).toEqual([false, false]);
  });

  it("confirms an inserted block gone by its own one-off's scoped id, not another one-off's insert of the same block", async () => {
    const block = (label: string) => ({ id: 'assembly', label, kind: 'rec', tag: 'activity', duration: 60, move: 'fixed', place: { at: '10:00' } });
    const mine = { id: `mail-assembly-${DATE}`, date: DATE, label: 'School assembly', source: 'manual', ops: [{ op: 'insert', block: block('School assembly') }] };
    const other = { id: `add-assembly-${DATE}`, date: DATE, label: 'Grade 3 assembly', source: 'manual', ops: [{ op: 'insert', block: block('Grade 3 assembly') }] };
    otto.source.oneoffs = [mine, other];
    expect((await undoSchoolMailEntry(mine.id)).ok).toBe(true);
    otto.versioned = false;
    otto.source.oneoffs = [mine, other];
    expect((await undoSchoolMailEntry(mine.id)).ok).toBe(false);
  });
});

describe('calendar sync: its own entry, re-applied over a fresh read', () => {
  const dentist: OneOff = { id: 'cal-ev1', date: DATE, label: 'Dentist', source: 'calendar', calendarUid: 'ev1', ops: [{ op: 'insert', block: { id: 'dentist', label: 'Dentist', kind: 'rec', tag: 'activity', duration: 60, move: 'fixed', place: { at: '15:00' } } }] };
  const add = putOneOff(dentist, { kind: 'present', date: DATE, id: 'dentist' });
  const remove = dropOneOff(dentist);

  it('a stale write keeps the edit that landed meanwhile and adds only its own one-off', async () => {
    otto.meanwhile = [unrelated];
    const read = await getOttoSchedule();
    const r = await updateOttoSchedule(read, latest => rebase(add, read, latest));
    expect(r.attempts).toBe(2);
    expect(otto.source.oneoffs.map((o: Json) => o.id)).toEqual(['chat-note-hat-0', 'cal-ev1']);
  });

  it('refuses when its own one-off was changed by another edit meanwhile', async () => {
    otto.source.oneoffs = [{ ...dentist, label: 'Old dentist' }];
    otto.meanwhile = [s => { s.oneoffs = [{ ...dentist, label: 'Edited by Operator' }]; }];
    const read = await getOttoSchedule();
    await expect(updateOttoSchedule(read, latest => rebase(add, read, latest))).rejects.toBeInstanceOf(OttoScheduleConflict);
    expect(writes()).toHaveLength(1);
    expect(otto.source.oneoffs[0].label).toBe('Edited by Operator');
  });

  it('the reverse removes only its own entry, over a fresh read, and writes nothing when it is already gone', async () => {
    otto.source.oneoffs = [dentist];
    otto.meanwhile = [unrelated];
    const read = await getOttoSchedule();
    await updateOttoSchedule(read, latest => rebase(remove, read, latest));
    expect(otto.source.oneoffs.map((o: Json) => o.id)).toEqual(['chat-note-hat-1']);
    otto.sent = [];
    const again = await getOttoSchedule();
    expect((await updateOttoSchedule(again, latest => rebase(remove, again, latest))).patch).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it("today's Otto: one plain write", async () => {
    otto.versioned = false;
    const read = await getOttoSchedule();
    await updateOttoSchedule(read, latest => rebase(add, read, latest));
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).not.toHaveProperty('expectedRevision');
  });
});
describe("school-mail reader: Child's teacher and model", () => {
  it('names his teacher and her row in a class-by-class schedule', () => {
    const s = readerSystem(4, 'Maple');
    expect(s).toContain("Child is in grade 4, in Maple's class;");
    expect(s).toContain(`his class's day on Maple's row (a row like "4-Maple" or "Maple"); another teacher's row, even in his grade, is not his class's day.`);
    expect(s).not.toMatch(/\{(GRADE|TEACHER|TEACHER_ROW)\}/);
  });
  it('with no teacher set, says nothing about one', () => {
    const s = readerSystem(4, '');
    expect(s).toContain('Child is in grade 4;');
    expect(s).not.toContain('lists classes by teacher');
    expect(s).not.toMatch(/\{(GRADE|TEACHER|TEACHER_ROW)\}/);
  });
  it('the sync passes the teacher, on Sonnet 5.5', async () => {
    const { lensCall } = await import('../src/platform/lens-call');
    const { getSchoolMailSettings } = await import('../src/otto/school-mail-settings');
    (getSchoolMailSettings as any).mockResolvedValueOnce({ enabled: true, senders: ['pta@school.example.test'], grade: '4', teacher: 'Maple', rules: '' });
    otto.extraction = { items: [], cancelled: [], reason: 'nothing for the school day' };
    (lensCall as any).mockClear();
    await runSchoolMailSync(NOW);
    const opts = (lensCall as any).mock.calls[0][1];
    expect(opts.model).toBe('claude-sonnet-5-5');
    expect(opts.system).toContain("in Maple's class");
    expect(opts.substrate['grounding.child_teacher']).toBe('Maple');
  });
});
describe('school-mail reader: a read that gives up is read again', () => {
  it('re-reads once, under its own correlation id, and applies the re-read', async () => {
    const { lensCall } = await import('../src/platform/lens-call');
    const gaveUpRead = { items: [], cancelled: [], reason: 'placeholder' };
    (lensCall as any).mockClear();
    (lensCall as any).mockImplementationOnce(async () => ({ content: [{ type: 'tool_use', name: 'extract_school_items', input: gaveUpRead }] }));
    await runSchoolMailSync(NOW);
    const calls = (lensCall as any).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1].correlationId).toBe('otto-mail-m1');
    expect(calls[0][1].substrate['cohort.read_attempt']).toBe('1');
    expect(calls[1][1].correlationId).toBe('otto-mail-m1-reread');
    expect(calls[1][1].substrate['cohort.read_attempt']).toBe('2');
    expect(writes()).toHaveLength(1);
  });
  it('a read with a real reason is read once', async () => {
    const { lensCall } = await import('../src/platform/lens-call');
    (lensCall as any).mockClear();
    await runSchoolMailSync(NOW);
    expect((lensCall as any).mock.calls).toHaveLength(1);
  });
});
describe("the web app's Otto page: it says what should change, and Life does the rest", () => {
  const soccer = { id: 'soccer', label: 'Soccer', kind: 'sport', tag: 'activity', duration: 60, recur: { days: [5], pick: 1 }, at: '16:00', prep: { travel: 15 } };
  const app = (edit: EditRequest, expectedRevision: number | null = otto.revision) => changeFromApp({ edit, expectedRevision, days: [DATE] });
  const day = () => compile(DATE);
  beforeEach(() => {
    otto.source.fixtures = [soccer];
    otto.source.baseline = { frames: { school: { wake: '07:00', sleep: '21:00', anchors: [{ role: 'block', tag: 'school', at: '08:30', end: '15:00' }] } } };
  });

  it('every change on a day is confirmed, one write each, and answered with the schedule and the day as they are now', async () => {
    const shows: [EditRequest, (phases: Json[]) => boolean][] = [
      [{ kind: 'half_day', date: DATE, end: '12:45' }, p => p.some(x => x.id === 'school' && x.end === '12:45')],
      [{ kind: 'remove', id: `half-day-${DATE}` }, p => p.some(x => x.id === 'school' && x.end === '15:00')],
      [{ kind: 'day_off', date: DATE }, p => !p.some(x => x.id === 'school')],
      [{ kind: 'add', date: DATE, label: 'Dentist', at: '10:00' }, p => p.some(x => x.label === 'Dentist' && x.start === '10:00')],
      [{ kind: 'occurrence', date: DATE, fixtureId: 'soccer', at: '17:00' }, p => p.some(x => x.id === 'soccer' && x.start === '17:00')],
      [{ kind: 'occurrence', date: DATE, fixtureId: 'soccer', skip: true }, p => !p.some(x => x.id === 'soccer')],
      [{ kind: 'restore', date: DATE, fixtureId: 'soccer', onDay: true }, p => p.some(x => x.id === 'soccer' && x.start === '16:00')],
    ];
    for (const [edit, shown] of shows) {
      const before = writes().length, r = await app(edit);
      expect([edit.kind, r.verified, r.reason]).toEqual([edit.kind, true, expect.any(String)]);
      expect(writes()).toHaveLength(before + 1);
      expect(shown(day())).toBe(true);
      expect(r.schedule!.revision).toBe(otto.revision);
      expect(r.days[DATE].phases).toEqual(day());
    }
  });

  it('writes the same half day and note as chat does', async () => {
    const { handleOttoSetDay } = await import('../src/otto/chat-actions');
    for (const [edit, chat] of [
      [{ kind: 'half_day', date: DATE, end: '12:45' }, { effect: 'half_day', date: DATE, end: '12:45' }],
      [{ kind: 'note', date: DATE, label: 'Wear green', scope: 'week' }, { effect: 'note', date: DATE, label: 'Wear green', scope: 'week' }],
    ] as [EditRequest, Json][]) {
      otto.source.oneoffs = [];
      expect((await app(edit)).verified).toBe(true);
      const fromApp = structuredClone(otto.source.oneoffs);
      otto.source.oneoffs = [];
      expect((await handleOttoSetDay(chat)).message).toContain('✓ Verified');
      expect(otto.source.oneoffs).toEqual(fromApp);
    }
  });

  it('an edited activity keeps what the page does not show; a new one gets its own id; a removed one is gone', async () => {
    expect((await app({ kind: 'activity', id: 'soccer', label: 'Soccer practice', days: [2, 5], at: 'varies', duration: 90 })).verified).toBe(true);
    expect(otto.source.fixtures).toEqual([{ ...soccer, label: 'Soccer practice', at: 'varies', duration: 90, recur: { days: [2, 5], pick: 1 } }]);
    expect((await app({ kind: 'activity', label: 'Soccer', days: [1], at: '15:00', detail: 'bring cleats' })).verified).toBe(true);
    expect(otto.source.fixtures[1]).toEqual({ id: 'soccer-2', label: 'Soccer', kind: 'sport', tag: 'activity', recur: { days: [1] }, at: '15:00', duration: 60, detail: 'bring cleats' });
    expect((await app({ kind: 'remove_activity', id: 'soccer' })).verified).toBe(true);
    expect(otto.source.fixtures.map((f: Json) => f.id)).toEqual(['soccer-2']);
  });

  it('a day type keeps its other fields, and says how the kiosk timing went', async () => {
    const r = await app({ kind: 'frame', frame: 'school', wake: '06:45', sleep: '20:30', schoolStart: '08:15', schoolEnd: '14:45' });
    expect(r).toMatchObject({ verified: true, kioskWindows: 'kept in step by Otto with the schedule' });
    expect(otto.source.baseline.frames.school).toEqual({ wake: '06:45', sleep: '20:30', anchors: [{ role: 'block', tag: 'school', at: '08:15', end: '14:45' }] });
  });

  it('saves nothing when the page showed an older schedule, or another edit lands during the save', async () => {
    await expect(app({ kind: 'day_off', date: DATE }, 9)).rejects.toBeInstanceOf(OttoScheduleConflict);
    expect(writes()).toHaveLength(0);
    otto.meanwhile = [unrelated];
    await expect(app({ kind: 'day_off', date: DATE })).rejects.toBeInstanceOf(OttoScheduleConflict);
    expect(writes()).toHaveLength(1);
    expect(otto.source.oneoffs.map((o: Json) => o.label)).toEqual(['Hat']);
  });

  it('reads a field the browser left out, and refuses a change it does not know', async () => {
    expect((await app({ kind: 'activity', id: null, label: 'Chess', days: [3], at: '15:30', detail: null } as any)).verified).toBe(true);
    await expect(app({ kind: 'erase' } as any)).rejects.toThrow('Unknown change "erase"');
    await expect(app(undefined as any)).rejects.toThrow('Unknown change');
  });

  it('never says done when the day does not show it', async () => {
    otto.source.oneoffs = [{ id: 'x', date: DATE, label: 'Half day', ops: [{ op: 'adjustSchool', end: '13:00' }] }];
    const r = await app({ kind: 'half_day', date: DATE, end: '12:45' });
    expect(r).toMatchObject({ verified: false, reason: expect.stringContaining('want 12:45, got 13:00') });
  });
});
describe('a weekly activity taken off one day', () => {
  const soccer = { id: 'soccer', label: 'Soccer', kind: 'sport', recur: { days: [5] }, at: '16:00' };
  const onDay = () => compile(DATE).some(p => p.id === 'soccer');
  beforeEach(() => { otto.source.fixtures = [soccer]; });
  afterEach(() => { vi.useRealTimers(); });

  it('from chat, comes off the day', async () => {
    const { handleOttoSetDay } = await import('../src/otto/chat-actions');
    const r = await handleOttoSetDay({ effect: 'cancel', date: DATE, label: 'Soccer' });
    expect(r.message).toContain('✓ Verified');
    expect(onDay()).toBe(false);
  });

  it('from a tagged event, comes off the day, and is back when the event is untagged', async () => {
    otto.events = [{ id: 'ev1', title: '#otto No soccer', start: `${DATE}T16:00:00-05:00`, end: `${DATE}T17:00:00-05:00` }];
    otto.proposal = { kind: 'cancel_activity', fixtureId: 'soccer', label: 'Soccer', reason: 'rained out' };
    vi.setSystemTime(new Date(`${DATE}T09:00:00-05:00`));
    expect(await runOttoCalendarSync()).toMatchObject({ applied: 1, failed: 0 });
    expect(onDay()).toBe(false);
    otto.events = [];
    expect(await runOttoCalendarSync()).toMatchObject({ reversed: 1, failed: 0 });
    expect(onDay()).toBe(true);
    expect(otto.pushes.map(p => p.title)).toEqual(['Otto · updated ✓', 'Otto · reverted']);
    expect(otto.ledger.size).toBe(0);
  });

  it('once the event has ended it stays off the day, though the calendar no longer lists it', async () => {
    otto.events = [{ id: 'ev1', title: '#otto No soccer', start: `${DATE}T16:00:00-05:00`, end: `${DATE}T17:00:00-05:00` }];
    otto.proposal = { kind: 'cancel_activity', fixtureId: 'soccer', label: 'Soccer', reason: 'rained out' };
    vi.setSystemTime(new Date(`${DATE}T09:00:00-05:00`));
    expect(await runOttoCalendarSync()).toMatchObject({ applied: 1, failed: 0 });
    otto.events = [];
    vi.setSystemTime(new Date(`${DATE}T17:01:00-05:00`));
    expect(await runOttoCalendarSync()).toMatchObject({ reversed: 0, failed: 0 });
    expect(onDay()).toBe(false);
    expect(otto.ledger.size).toBe(0);
  });
});
