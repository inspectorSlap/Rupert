// The web app's Otto page: the week is read all at once, a change says what should change and Life does the rest
// (otto-schedule-workers.test.ts), and a schedule that moved meanwhile is never written over.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { kioskWindowsFrom } from '../src/otto/admin-client';
import { pageScript } from './helpers/page';

const page = readFileSync(join(__dirname, '../hosting/modules/otto.js'), 'utf8');

it('reads the 7 days in parallel, never one after another', () => {
  expect(page).toMatch(/await Promise\.all\(dates\.map\(date => _fns\.httpsCallable\('ottoPreviewDay'\)/);
  expect(page).not.toMatch(/for \(let i = 0; i < 7; i\+\+\) \{\s*const date[^]*?await _fns\.httpsCallable\('ottoPreviewDay'\)/);
});

it("takes an activity off one day by skipping that week's: Otto ignores a one-off cancel of a weekly activity", () => {
  expect(page).toMatch(/a === 'skip'\) return void act\('day', \{ kind: 'occurrence', \.\.\.week, skip: true \}/);
  expect(page).not.toMatch(/op: 'cancel'/);
});

describe('kiosk screen timing follows the school day', () => {
  const baseline = { frames: { school: { wake: '07:30', sleep: '21:30', anchors: [{ id: 'school', role: 'block', at: '08:30', end: '15:00' }] } } };
  it('copies wake, school and lights out, keeping nightStart', () => {
    expect(kioskWindowsFrom(baseline, { nightStart: '20:30', schoolStart: '09:00' }))
      .toEqual({ wake: '07:30', bedtime: '21:30', schoolStart: '08:30', schoolEnd: '15:00', nightStart: '20:30' });
  });
  it('does nothing when the school day is incomplete', () => {
    expect(kioskWindowsFrom({ frames: { school: { wake: '07:30', anchors: [] } } })).toBeNull();
  });
});

/** The real page's act(), with the functions it calls played. */
function editor(snapshot: unknown, call: (name: string, body: unknown) => Promise<unknown>) {
  const renders: boolean[] = [];
  const context = { snapshot, call, renders, document: { getElementById: () => null } } as Record<string, unknown>;
  runInNewContext(pageScript('otto') + `
    _sched = snapshot;
    _fns = { httpsCallable: name => body => call(name, body) };
    render = (keepDrafts = true) => { renders.push(keepDrafts); };
    globalThis.save = (edit, days) => act('day', edit, days || [], 'note added');
    globalThis.state = () => ({ sched: _sched, res: _res.day, busy: _busy, days: _days });
  `, context);
  return {
    renders,
    save: context.save as (edit: object, days?: string[]) => Promise<void>,
    state: context.state as () => { sched: any; res: { ok: boolean; msg: string }; busy: string; days: Record<string, any> },
  };
}
const DAY = '2026-11-27', NOTE = { kind: 'note', date: DAY, label: 'Bring a coat' };
const saves = (call: { mock: { calls: [string, any][] } }) => call.mock.calls.filter(([name]) => name === 'ottoChange').map(([, body]) => body);

describe('a change from the page', () => {
  it('carries the revision of the schedule it was made on, and then shows the schedule and day Life read back', async () => {
    const after = { revision: 5, oneoffs: [{ id: 'mine' }] }, day = { phases: [{ id: 'mine' }] };
    const call = vi.fn(async (_name: string, _body: any): Promise<unknown> => ({ data: { verified: true, schedule: after, days: { [DAY]: day } } }));
    const ui = editor({ revision: 4, oneoffs: [] }, call);
    await ui.save(NOTE, [DAY]);
    expect(saves(call)).toEqual([{ edit: NOTE, days: [DAY], expectedRevision: 4 }]);
    expect(ui.state()).toMatchObject({ sched: after, days: { [DAY]: day }, busy: '', res: { ok: true, msg: 'Done: note added.' } });
  });

  it('on an Otto without revisions says it has none', async () => {
    const call = vi.fn(async (_name: string, _body: any): Promise<unknown> => ({ data: { verified: true } }));
    await editor({ oneoffs: [] }, call).save(NOTE);
    expect(saves(call)[0].expectedRevision).toBeNull();
  });

  it('that Otto does not show afterwards is never called done', async () => {
    const ui = editor({ revision: 4 }, async () => ({ data: { verified: false, reason: 'the day does not show it' } }));
    await ui.save(NOTE);
    expect(ui.state().res).toEqual({ ok: false, msg: 'Saved, but not confirmed: the day does not show it' });
  });

  it('on a schedule that moved: read again, said plainly, typed values dropped, and never sent twice', async () => {
    const theirs = { revision: 6, oneoffs: [{ id: 'theirs' }] };
    const call = vi.fn(async (name: string, _body: any): Promise<unknown> => {
      if (name === 'ottoChange') throw Object.assign(new Error('the schedule changed'), { code: 'functions/aborted' });
      return { data: name === 'ottoGetSchedule' ? theirs : { date: DAY, revision: 6, phases: [{ id: 'theirs' }] } };
    });
    const ui = editor({ revision: 4, oneoffs: [] }, call);
    await ui.save(NOTE, [DAY]);
    expect(saves(call)).toHaveLength(1);
    const now = ui.state();
    expect(now.res).toEqual({ ok: false, msg: expect.stringContaining("Not saved: Otto's schedule changed while you were editing") });
    expect(now.sched).toEqual(theirs);
    expect(now.days[DAY].phases).toEqual([{ id: 'theirs' }]);
    expect(now.busy).toBe('');
    expect(ui.renders.at(-1)).toBe(false); // the open editors show what Otto has now, not what was typed
    call.mockImplementation(async () => ({ data: { verified: true } }));
    await ui.save(NOTE);
    expect(saves(call).at(-1).expectedRevision).toBe(6);
  });

  it('that Life refuses is reported as it is, with nothing read again', async () => {
    const call = vi.fn(async (_name: string, _body: any): Promise<unknown> => { throw Object.assign(new Error('Pick a date.'), { code: 'functions/invalid-argument' }); });
    const ui = editor({ revision: 4 }, call);
    await ui.save(NOTE);
    expect(call).toHaveBeenCalledOnce();
    expect(ui.state().res).toEqual({ ok: false, msg: 'Not saved: Pick a date.' });
  });
});
