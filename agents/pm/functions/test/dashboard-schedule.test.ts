import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { settings } from '../src/profile/settings';
import { hostingScript } from './helpers/installation';

const inZone = (timezone: string) => ({ ...settings, schedule: { ...settings.schedule, timezone } });
function page(timezone = 'America/New_York') {
  const context = createContext({ esc: String, window: {}, document: { getElementById: () => ({ addEventListener: () => {} }) }, setTimeout: () => {} });
  runInContext(hostingScript(['clock'], inZone(timezone)), context);
  return (code: string) => runInContext(code, context);
}

describe('the dashboard clock', () => {
  it.each([
    ['America/New_York', '2026-11-01T00:30', '2026-11-01T04:30:00.000Z'],
    ['America/New_York', '2026-11-01T09:00', '2026-11-01T14:00:00.000Z'],
    ['Europe/Berlin', '2027-03-28T09:00', '2027-03-28T07:00:00.000Z'],
    ['Europe/Berlin', '2027-03-28T01:00', '2027-03-28T00:00:00.000Z'],
    ['Asia/Kolkata', '2026-12-26T09:00', '2026-12-26T03:30:00.000Z'],
    ['Australia/Sydney', '2026-10-04T00:00', '2026-10-03T14:00:00.000Z'],
    ['Australia/Sydney', '2026-10-04T09:00', '2026-10-03T22:00:00.000Z'],
  ])('in %s, a reminder set for %s is due at %s', (zone, wall, instant) => {
    const run = page(zone);
    expect(run(`fromWallClock('${wall}').toISOString()`)).toBe(instant);
    expect(run(`wallClock(new Date('${instant}'))`)).toBe(wall);
  });

  it('knows the first and last day of a work week', () => {
    const run = page();
    expect(run(`JSON.stringify(workWeekOf('2026-12-06', ['mon','tue','wed','thu','fri']))`)).toBe('{"first":"2026-11-30","last":"2026-12-04"}');
    expect(run(`JSON.stringify(workWeekOf('2026-12-06', ['mon','tue','wed','thu','sun']))`)).toBe('{"first":"2026-12-06","last":"2026-12-10"}');
  });
});

describe('working days on the Scheduling page', () => {
  function schedule(saved: Record<string, unknown>) {
    const fields: Record<string, any> = { 'schedule-prefs-form': { innerHTML: '' }, 'save-schedule-btn': {}, 'schedule-save-msg': { style: {} } };
    const manage = vi.fn(async ({ action }: any) => ({ data: action === 'getSchedule' ? { prefs: saved } : { success: true } }));
    const context = createContext({
      esc: String, window: {}, setTimeout: () => {},
      document: { getElementById: (id: string) => fields[id] ?? (id.startsWith('add-') ? { addEventListener: () => {} } : undefined) },
      firebase: { functions: () => ({ httpsCallable: () => manage }) },
    });
    runInContext(hostingScript(['clock', 'store', 'config'], inZone('America/New_York')), context);
    /** What a browser would make of the form that was drawn. */
    const read = () => {
      for (const [, id, checked] of fields['schedule-prefs-form'].innerHTML.matchAll(/id="(sched-wd-\w+)" (checked)?/g)) fields[id] = { checked: !!checked };
      for (const [, id, value] of fields['schedule-prefs-form'].innerHTML.matchAll(/id="(sched-dw-\w+)" [^>]*? value="([\d.]+)"/g)) fields[id] = { value };
    };
    return { fields, manage, read, run: (code: string) => runInContext(code, context) };
  }
  const saved = { workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'], dayWeights: { mon: 0.5, tue: 0.6, wed: 0.7, thu: 0.8, fri: 0.2 }, preferredWindow: { startHour: 9, endHour: 17 }, absoluteCutoff: 17, hardBlocks: [], softBlocks: [] };
  const sent = (page: ReturnType<typeof schedule>) => page.manage.mock.calls.filter(([call]) => call.action === 'saveSchedule').map(([call]) => call.prefs);

  it('saves the same days and preferences when nothing was changed', async () => {
    const page = schedule(structuredClone(saved));
    await page.run('loadSchedulePrefs()');
    page.read();
    expect(Object.keys(page.fields).filter(id => id.startsWith('sched-wd-'))).toHaveLength(7);
    await page.run('saveSchedulePrefs()');
    expect(JSON.parse(JSON.stringify(sent(page)[0]))).toMatchObject({ workingDays: saved.workingDays, dayWeights: saved.dayWeights });
  });

  it('saves a Sunday to Thursday week, and refuses one with no days', async () => {
    const page = schedule(structuredClone(saved));
    await page.run('loadSchedulePrefs()');
    page.read();
    page.fields['sched-wd-fri'].checked = false;
    page.fields['sched-wd-sun'].checked = true;
    await page.run('saveSchedulePrefs()');
    expect(JSON.parse(JSON.stringify(sent(page)[0]))).toMatchObject({ workingDays: ['mon', 'tue', 'wed', 'thu', 'sun'], dayWeights: { sun: 0.5 } });
    expect(page.run('store.workingDays.join()')).toBe('mon,tue,wed,thu,sun');

    for (const id of Object.keys(page.fields)) if (id.startsWith('sched-wd-')) page.fields[id].checked = false;
    await page.run('saveSchedulePrefs()');
    expect(sent(page)).toHaveLength(1);
    expect(page.fields['schedule-save-msg'].textContent).toContain('at least one working day');
  });
});
