import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { hostingScript } from './helpers/installation';

const status = (name: string, meaning: string | null, suggested = true, color = '#123456') => ({ name, meaning, suggested, color });
const records = () => ({
  listId: 'records', name: 'Records', brandId: 'compass', saved: false, draftsNow: ['in review', 'complete'], draftOn: [] as string[],
  statuses: [status('queued', 'waiting'), status('released', 'live'), status('Zur Abnahme', null)],
});

function page(lists: unknown[]) {
  const element = () => ({ innerHTML: '', textContent: '', style: {} as Record<string, string>, on: {} as Record<string, any>, addEventListener(type: string, run: any) { this.on[type] = run; } });
  const fields: Record<string, ReturnType<typeof element>> = {};
  for (const id of ['ticket-statuses', 'ticket-statuses-badge', 'ticket-statuses-refresh', 'status-msg-0']) fields[id] = element();
  const manage = vi.fn(async ({ action }: any) => ({ data: action === 'read' ? { lists: structuredClone(lists) } : { success: true } }));
  const confirm = vi.fn(() => true);
  const context = createContext({
    window: {}, confirm, console,
    document: { getElementById: (id: string) => fields[id], querySelector: () => null },
    firebase: { functions: () => ({ httpsCallable: () => manage }) },
  });
  runInContext(hostingScript(['clock', 'store', 'utils', 'statuses']), context);
  const run = (code: string) => runInContext(code, context);
  const change = (dataset: Record<string, string>, value: string | boolean) =>
    fields['ticket-statuses'].on.change({ target: { dataset, type: typeof value === 'boolean' ? 'checkbox' : 'select-one', checked: value, value } });
  return { fields, manage, confirm, run, change, html: () => fields['ticket-statuses'].innerHTML };
}
const saved = (p: ReturnType<typeof page>) => JSON.parse(JSON.stringify(p.manage.mock.calls.map(([call]) => call).filter(call => call.action === 'save')));

describe('the Ticket statuses page', () => {
  const AMBER = 'var(--amber)">Drafts a reply', GREEN = 'var(--green)">Drafts a reply', UNSAVED = 'Save to apply';

  it('shows each status, and tells what drafts today from what would after a save', async () => {
    const p = page([{ ...records(), draftOn: ['live', 'checking'], statuses: [...records().statuses, status('in review', 'checking')] }]);
    await p.run('loadTicketStatuses()');
    for (const words of ['Records', 'queued', 'released', 'Zur Abnahme', UNSAVED, AMBER, GREEN]) expect(p.html()).toContain(words);
    expect(p.html()).toContain('<option value="live" selected>Live</option>');
    expect(p.fields['ticket-statuses-badge'].textContent).toBe('');
  });

  it('saves what was chosen, and leaves out a status with no meaning', async () => {
    const p = page([records()]);
    await p.run('loadTicketStatuses()');
    p.change({ list: '0', draft: 'live' }, true);
    p.change({ list: '0', status: '0' }, 'working');
    expect(p.html()).toContain(AMBER);
    await p.run('saveTicketStatuses(0)');
    expect(saved(p)).toEqual([{ action: 'save', listId: 'records', draftOn: ['live'],
      statuses: [{ status: 'queued', meaning: 'working' }, { status: 'released', meaning: 'live' }] }]);
    expect(p.html()).toContain('badge-amber">New');
    expect(p.fields['ticket-statuses-badge'].textContent).toBe(' (1 new)');

    p.change({ list: '0', status: '2' }, 'live');
    expect(p.html()).toContain(UNSAVED);
    expect(p.html()).toContain(AMBER);
    await p.run('saveTicketStatuses(0)');
    expect(p.html()).toContain(GREEN);
    expect(p.html()).not.toContain('var(--amber)');
    expect(p.fields['status-msg-0'].textContent).toBe('Saved');
  });

  it('names the direct-release tag only on a list whose tickets carry it', async () => {
    const p = page([{ ...records(), directReleaseTag: 'direct' }]);
    await p.run('loadTicketStatuses()');
    expect(p.html().match(/DIRECT/g)).toHaveLength(1);
    const other = page([records()]);
    await other.run('loadTicketStatuses()');
    expect(other.html()).not.toMatch(/direct/i);
  });

  it('says so when a save is refused, and keeps the list unsaved', async () => {
    const p = page([records()]);
    await p.run('loadTicketStatuses()');
    p.manage.mockRejectedValueOnce(new Error('No'));
    await p.run('saveTicketStatuses(0)');
    expect(p.fields['status-msg-0'].textContent).toBe('Not saved: No');
    expect(p.html()).toContain(UNSAVED);
  });

  it('cannot save a list ClickUp would not show, and prints names as text', async () => {
    const p = page([{ ...records(), name: '<b>x</b>', error: 'ClickUp read list failed 404', statuses: [status('<img src=x>', 'live', false, 'red;x')] }]);
    await p.run('loadTicketStatuses()');
    expect(p.html()).toContain('data-save="0" disabled');
    expect(p.html()).toContain('ClickUp read list failed 404');
    expect(p.html()).not.toMatch(/<img|<b>x|red;x/);
  });

  it('asks before going back to the names, and reads ClickUp again when told to', async () => {
    const p = page([{ ...records(), saved: true }]);
    await p.run('loadTicketStatuses()');
    p.confirm.mockReturnValueOnce(false);
    await p.run('forgetTicketStatuses(0)');
    expect(p.manage).toHaveBeenCalledTimes(1);
    await p.run('forgetTicketStatuses(0)');
    expect(p.manage.mock.calls.map(([call]) => call.action)).toEqual(['read', 'forget', 'read']);
    await p.fields['ticket-statuses-refresh'].on.click();
    expect(p.manage.mock.calls.at(-1)![0]).toMatchObject({ action: 'read', fresh: true });
  });
});
