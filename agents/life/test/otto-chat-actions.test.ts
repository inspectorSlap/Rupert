import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const otto = vi.hoisted(() => ({
  schedule: {} as any,
  writes: [] as any[],
  compiled: [] as any[],
  previewFails: false,
  applyWrites: false,
  readFailsAfterWrite: false,
  storeAs: null as null | ((o: any) => any),
  otherEdit: null as null | ((schedule: any) => void),
}));

vi.mock('../src/otto/admin-client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/otto/admin-client')>();
  return {
    ...real,
    getOttoSchedule: vi.fn(async () => {
      if (otto.readFailsAfterWrite && otto.writes.length) throw new Error('Otto adminGetSchedule failed (503)');
      return structuredClone(otto.schedule);
    }),
    setOttoSchedule: vi.fn(async (body: any) => {
      otto.writes.push(body);
      if (otto.otherEdit) {
        otto.otherEdit(otto.schedule);
        otto.otherEdit = null;
        otto.schedule.revision = (otto.schedule.revision ?? 0) + 1;
      }
      if (otto.schedule.revision !== undefined && body.expectedRevision !== otto.schedule.revision) {
        throw new real.OttoScheduleConflict('Schedule changed. Reload it and recompute the update.');
      }
      const { expectedRevision: _rev, ...patch } = structuredClone(body);
      if (otto.applyWrites) {
        if (otto.storeAs && patch.oneoffs) patch.oneoffs = patch.oneoffs.map(otto.storeAs);
        Object.assign(otto.schedule, patch);
      }
      if (otto.schedule.revision === undefined) return { ok: true, wrote: Object.keys(patch) };
      otto.schedule.revision += 1;
      return { ok: true, wrote: Object.keys(patch), revision: otto.schedule.revision };
    }),
    previewOttoDay: vi.fn(async (date: string) => {
      if (otto.previewFails) throw new Error('Otto adminPreviewDay failed (503)');
      return { ok: true, date, phases: otto.compiled, flags: [] };
    }),
  };
});

import { handleOttoSetDay, handleOttoSetOccurrence, handleOttoSetWindows } from '../src/otto/chat-actions';

const ph = (id: string, label: string, start: string) => ({ id, label, kind: 'free', start });
const DAY = [ph('dinner', 'Dinner', '18:00'), ph('bed', 'Brush teeth + in bed', '21:30')];
const SAID_SET = /✓ Verified|Safe to tell Operator/;

beforeEach(() => {
  otto.schedule = {
    baseline: { frames: { school: { wake: '07:00', sleep: '21:00' } } },
    fixtures: [{ id: 'soccer-game', label: 'Soccer game', at: '09:00' }],
    occurrences: [],
    oneoffs: [{ id: 'add-going-to-the-farm-2026-10-10', date: '2026-10-10', label: 'Going to the farm!', ops: [] }],
  };
  otto.writes = [];
  otto.compiled = DAY;
  otto.previewFails = false;
  otto.applyWrites = false;
  otto.readFailsAfterWrite = false;
  otto.storeAs = null;
  otto.otherEdit = null;
});

function expectUnconfirmed(r: { message: string; grounding: Record<string, string> }) {
  expect(r.message).not.toMatch(SAID_SET);
  expect(r.message).toContain('did NOT take effect');
  expect(r.message).toContain("DO NOT tell Operator it's done");
  expect(r.grounding['grounding.otto_action_verified']).toBe('false');
}

describe('otto_set_day add', () => {
  const farm = { date: '2026-11-07', effect: 'add', label: 'Going to the farm!', at: '13:00' };

  it('reports set when the compiled day shows the event at the requested time', async () => {
    otto.compiled = [ph('going-to-the-farm', 'Going to the farm!', '13:00'), ...DAY];
    const r = await handleOttoSetDay(farm);
    expect(otto.writes).toHaveLength(1);
    expect(r.message).toMatch(SAID_SET);
    expect(r.grounding['grounding.otto_action_verified']).toBe('true');
  });

  it('never reports set when the write returns ok but the compiled day lacks the event', async () => {
    const r = await handleOttoSetDay(farm);
    expect(otto.writes).toHaveLength(1);
    expectUnconfirmed(r);
  });

  it('never reports set when a same-named block sits at another time', async () => {
    otto.compiled = [ph('going-to-the-farm', 'Going to the farm!', '09:00'), ...DAY];
    expectUnconfirmed(await handleOttoSetDay(farm));
  });

  it('never reports set when the compiled day cannot be read back', async () => {
    otto.previewFails = true;
    const r = await handleOttoSetDay(farm);
    expectUnconfirmed(r);
    expect(r.message).toContain('could not read');
  });
});

describe('otto_set_day day_off / cancel', () => {
  it('never reports a day off when school is still on the compiled day', async () => {
    otto.compiled = [ph('school', 'School', '08:30'), ...DAY];
    expectUnconfirmed(await handleOttoSetDay({ date: '2026-11-09', effect: 'day_off' }));
  });

  it('never reports a cancel when the fixture is still on the compiled day', async () => {
    otto.compiled = [ph('soccer-game', 'Soccer game', '09:00'), ...DAY];
    expectUnconfirmed(await handleOttoSetDay({ date: '2026-11-08', effect: 'cancel', id: 'soccer-game' }));
  });
});

describe('otto_set_occurrence', () => {
  it('never reports a new kickoff time while the game still compiles at the old one', async () => {
    otto.compiled = [ph('soccer-game', 'Soccer game', '09:00'), ...DAY];
    expectUnconfirmed(await handleOttoSetOccurrence({ fixtureId: 'soccer-game', date: '2026-11-08', at: '10:00' }));
  });

  it('reports set when the game compiles at the new time', async () => {
    otto.compiled = [ph('soccer-game', 'Soccer game', '10:00'), ...DAY];
    const r = await handleOttoSetOccurrence({ fixtureId: 'soccer-game', date: '2026-11-08', at: '10:00' });
    expect(r.message).toMatch(SAID_SET);
  });
});

describe('otto_set_windows', () => {
  it('never reports set when the re-read baseline still has the old time', async () => {
    expectUnconfirmed(await handleOttoSetWindows({ frame: 'school', wake: '06:45' }));
  });
});
describe('otto_set_day note', () => {
  const green = { date: '2026-11-13', effect: 'note', label: 'Wear green' };

  it('writes a chat-note one-off with no time and no ops', async () => {
    otto.applyWrites = true;
    await handleOttoSetDay(green);
    expect(otto.writes).toHaveLength(1);
    const note = otto.writes[0].oneoffs.find((o: any) => o.kind === 'note');
    expect(note).toEqual({ id: 'chat-note-wear-green-2026-11-13', date: '2026-11-13', label: 'Wear green', source: 'manual', kind: 'note', scope: 'day', ops: [] });
    expect(note.id.startsWith('mail-')).toBe(false);
    expect(otto.writes[0].oneoffs.map((o: any) => o.id)).toContain('add-going-to-the-farm-2026-10-10');
  });

  it('reports set only when the note is on the stored schedule', async () => {
    otto.applyWrites = true;
    const r = await handleOttoSetDay(green);
    expect(r.message).toMatch(SAID_SET);
    expect(r.message).toContain('stored schedule');
    expect(r.grounding['grounding.otto_action_kind']).toBe('set_day:note');
    expect(r.grounding['grounding.otto_action_verified']).toBe('true');
  });

  it('never reports set when the write returns ok but nothing lands', async () => {
    expectUnconfirmed(await handleOttoSetDay(green));
  });

  it('never reports set when the store keeps it as something other than the note', async () => {
    otto.applyWrites = true;
    otto.storeAs = (o: any) => (o.kind === 'note' ? { ...o, kind: undefined } : o);
    expectUnconfirmed(await handleOttoSetDay(green));
  });

  it('never reports a week note set when it is stored as a single day', async () => {
    otto.applyWrites = true;
    otto.storeAs = (o: any) => (o.kind === 'note' ? { ...o, scope: 'day' } : o);
    expectUnconfirmed(await handleOttoSetDay({ ...green, label: 'Spirit week', scope: 'week' }));
  });

  it('never reports set when the schedule cannot be read back', async () => {
    otto.applyWrites = true;
    otto.readFailsAfterWrite = true;
    const r = await handleOttoSetDay(green);
    expectUnconfirmed(r);
    expect(r.message).toContain('could not read');
  });

  it('writes nothing without a label', async () => {
    const r = await handleOttoSetDay({ date: '2026-11-13', effect: 'note' });
    expect(otto.writes).toHaveLength(0);
    expect(r.message).not.toMatch(SAID_SET);
    expect(r.grounding['grounding.otto_action_applied']).toBe('false');
  });
});

describe('otto_set_day remove_note', () => {
  const note = { id: 'chat-note-wear-green-2026-11-13', date: '2026-11-13', label: 'Wear green', source: 'manual', kind: 'note', scope: 'day', ops: [] };
  beforeEach(() => { otto.schedule.oneoffs.push(note); });

  it('reports removed only when the note is gone from the stored schedule', async () => {
    otto.applyWrites = true;
    const r = await handleOttoSetDay({ date: '2026-11-13', effect: 'remove_note', id: note.id });
    expect(otto.writes[0].oneoffs.map((o: any) => o.id)).toEqual(['add-going-to-the-farm-2026-10-10']);
    expect(r.message).toMatch(SAID_SET);
  });

  it('never reports removed when the note is still stored', async () => {
    expectUnconfirmed(await handleOttoSetDay({ date: '2026-11-13', effect: 'remove_note', id: note.id }));
  });

  it('leaves school-mail entries to school_mail undo', async () => {
    otto.schedule.oneoffs.push({ ...note, id: 'mail-wear-green-2026-11-13' });
    const r = await handleOttoSetDay({ date: '2026-11-13', effect: 'remove_note', id: 'mail-wear-green-2026-11-13' });
    expect(otto.writes).toHaveLength(0);
    expect(r.message).toContain('school_mail');
  });

  it('refuses a timed entry', async () => {
    const r = await handleOttoSetDay({ date: '2026-10-10', effect: 'remove_note', id: 'add-going-to-the-farm-2026-10-10' });
    expect(otto.writes).toHaveLength(0);
    expect(r.message).not.toMatch(SAID_SET);
  });
});
describe('Otto schedule revisions from chat', () => {
  const farm = { date: '2026-11-07', effect: 'add', label: 'Going to the farm!', at: '13:00' };

  it("today's Otto (no revision): writes with no expectedRevision, as before", async () => {
    otto.compiled = [ph('going-to-the-farm', 'Going to the farm!', '13:00'), ...DAY];
    const r = await handleOttoSetDay(farm);
    expect(otto.writes).toHaveLength(1);
    expect(otto.writes[0].expectedRevision).toBeUndefined();
    expect(r.message).toMatch(SAID_SET);
  });

  it('new Otto: every chat write carries the revision of its own read', async () => {
    otto.schedule.revision = 7;
    otto.compiled = [ph('add-going-to-the-farm-2026-11-07:going-to-the-farm', 'Going to the farm!', '13:00'), ...DAY];
    await handleOttoSetDay(farm);
    await handleOttoSetOccurrence({ fixtureId: 'soccer-game', date: '2026-11-08', at: '10:00' });
    await handleOttoSetWindows({ frame: 'school', wake: '06:45' });
    await handleOttoSetDay({ date: '2026-11-09', effect: 'note', label: 'Wear green' });
    expect(otto.writes.map(w => w.expectedRevision)).toEqual([7, 8, 9, 10]);
  });

  it('a stale revision: re-reads, says the schedule changed under Operator, and never re-sends the edit', async () => {
    otto.schedule.revision = 7;
    otto.otherEdit = s => { s.oneoffs.push({ id: 'day-off-2026-11-07', date: '2026-11-07', label: 'No school', ops: [{ op: 'setFrame', frame: 'open' }] }); };
    const r = await handleOttoSetDay(farm);
    expect(otto.writes).toHaveLength(1);
    expect(otto.writes[0].expectedRevision).toBe(7);
    expect(r.message).toContain('schedule changed under him');
    expect(r.message).toContain('NOTHING was saved');
    expect(r.message).toContain('"No school" (id:day-off-2026-11-07)');
    expect(r.message).not.toMatch(SAID_SET);
    expect(r.grounding['grounding.otto_action_applied']).toBe('false');
    expect(r.grounding['grounding.otto_action_verified']).toBe('false');
    expect(otto.schedule.oneoffs.some((o: any) => o.id === 'add-going-to-the-farm-2026-11-07')).toBe(false);
  });

  it('a stale revision on every write tool: one write each, and the same report', async () => {
    const stale = async (run: () => Promise<{ message: string }>) => {
      otto.writes = [];
      otto.schedule.revision = 3;
      otto.otherEdit = s => { s.occurrences.push({ fixtureId: 'soccer-game', date: '2026-11-08', at: '11:00' }); };
      const r = await run();
      expect(otto.writes).toHaveLength(1);
      expect(r.message).toContain('schedule changed under him');
    };
    await stale(() => handleOttoSetOccurrence({ fixtureId: 'soccer-game', date: '2026-11-08', at: '10:00' }));
    await stale(() => handleOttoSetWindows({ frame: 'school', wake: '06:45' }));
    await stale(() => handleOttoSetDay({ date: '2026-11-09', effect: 'note', label: 'Wear green' }));
    otto.schedule.oneoffs.push({ id: 'chat-note-hat-2026-11-09', date: '2026-11-09', label: 'Hat', kind: 'note', scope: 'day', ops: [] });
    await stale(() => handleOttoSetDay({ date: '2026-11-09', effect: 'remove_note', id: 'chat-note-hat-2026-11-09' }));
  });
});

describe('scoped inserted-block ids (otto #53)', () => {
  const farm = { date: '2026-11-07', effect: 'add', label: 'Going to the farm!', at: '13:00' };

  it("verifies an added event by Otto's scoped phase id, and by the raw id from today's Otto", async () => {
    otto.compiled = [{ id: 'add-going-to-the-farm-2026-11-07:going-to-the-farm', label: 'Farm trip', kind: 'rec', start: '13:00' }, ...DAY];
    expect((await handleOttoSetDay(farm)).message).toMatch(SAID_SET);
    otto.compiled = [{ id: 'going-to-the-farm', label: 'Farm trip', kind: 'rec', start: '13:00' }, ...DAY];
    expect((await handleOttoSetDay(farm)).message).toMatch(SAID_SET);
  });

  it("does not take another one-off's insert of the same block as this one", async () => {
    otto.compiled = [{ id: 'add-going-to-the-farm-2026-11-01:going-to-the-farm', label: 'Farm trip', kind: 'rec', start: '13:00' }, ...DAY];
    expectUnconfirmed(await handleOttoSetDay(farm));
  });

  it('cancels an inserted block named by its scoped id through its raw id, and sees it still there either way', async () => {
    otto.schedule.oneoffs.push({ id: 'add-dentist-2026-11-07', date: '2026-11-07', label: 'Dentist', ops: [{ op: 'insert', block: { id: 'dentist', label: 'Dentist' } }] });
    otto.compiled = [{ id: 'add-dentist-2026-11-07:dentist', label: 'Dentist', kind: 'rec', start: '15:00' }, ...DAY];
    const r = await handleOttoSetDay({ date: '2026-11-07', effect: 'cancel', id: 'add-dentist-2026-11-07:dentist' });
    const cancel = otto.writes[0].oneoffs.at(-1);
    expect(cancel.ops).toEqual([{ op: 'cancel', target: { id: 'dentist' } }]);
    expectUnconfirmed(r);
    otto.compiled = DAY;
    expect((await handleOttoSetDay({ date: '2026-11-07', effect: 'cancel', id: 'dentist' })).message).toMatch(SAID_SET);
  });
});
