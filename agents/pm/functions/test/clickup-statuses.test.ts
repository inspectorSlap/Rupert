import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({
  get db() { return fs.current.db; },
  get admin() { return fs.current.admin; },
}));
const cfg = vi.hoisted(() => ({ draftTriggerStatuses: ['in review', 'complete'], perBrandDraftTriggers: { harbor: ['validate', 'deployed'] } }));
vi.mock('../src/firestore/config', () => ({ getConfig: async () => cfg }));
vi.mock('../src/gmail/reader', () => ({ fetchEmailByMessageId: vi.fn() }));
vi.mock('../src/gmail/drafts', async original => ({ ...await original<object>(), createEmailDraft: vi.fn() }));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: vi.fn(async () => {}), notifyDraftCreated: vi.fn(async () => {}) }));
vi.mock('../src/skills/pangram-check', () => ({ scoreDraftAsync: vi.fn(async () => {}) }));
vi.mock('../src/personas/extractor', () => ({ extractPersona: vi.fn(async () => {}) }));

import { fakeFirestore } from './helpers/fake-firestore';
import { fetchEmailByMessageId } from '../src/gmail/reader';
import { createEmailDraft } from '../src/gmail/drafts';
import { DIRECT_RELEASE_TAG } from '../src/clickup/direct-release';

/** Invented lists. `records` has no staging step, and `portal` is named in German. */
const LISTS: Record<string, { status: string; type: string; orderindex: number; color: string }[]> = Object.fromEntries(Object.entries({
  website: [['Complete', 'closed'], ['validate', 'custom'], ['to do', 'open'], ['in progress', 'custom']],
  records: [['queued', 'open'], ['drafting', 'custom'], ['released', 'done'], ['archived', 'closed']],
  portal: [['Offen', 'open'], ['In Arbeit', 'custom'], ['Zur Abnahme', 'custom'], ['Veröffentlicht', 'done'], ['Geschlossen', 'closed']],
}).map(([id, rows]) => [id, rows.map(([status, type], i) => ({ status, type, orderindex: id === 'website' ? [3, 2, 0, 1][i] : i, color: '#123456' }))]));

const RECORDS = { listId: 'records', draftOn: ['live'], statuses: [
  { status: 'queued', meaning: 'waiting' }, { status: 'drafting', meaning: 'working' }, { status: 'released', meaning: 'live' }, { status: 'archived', meaning: 'closed' }] };
const PORTAL = { listId: 'portal', draftOn: ['ready', 'live'], statuses: [
  { status: 'Offen', meaning: 'waiting' }, { status: 'In Arbeit', meaning: 'working' }, { status: 'Zur Abnahme', meaning: 'ready' },
  { status: 'Veröffentlicht', meaning: 'live' }, { status: 'Geschlossen', meaning: 'closed' }] };

let tasks: Record<string, any>;
let calls: { method: string; path: string; query: URLSearchParams; body: any }[];
let refuse: ((method: string, path: string) => boolean) | undefined;
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  fs.current = fakeFirestore();
  process.env['CLICKUP_API_TOKEN'] = 'test-only';
  tasks = {}; calls = []; refuse = undefined;
  let sortOrder = 0;
  for (const [id, brandId] of [['website', 'harbor'], ['records', 'compass'], ['portal', 'compass']]) {
    await fs.current.db.collection('clickupLists').doc(`pm-${id}`).set({ displayName: `The ${id} list`, brandId, clickupListId: id, sortOrder: sortOrder++ });
  }
  vi.stubGlobal('fetch', vi.fn(async (address: string, init?: RequestInit) => {
    const url = new URL(address), path = url.pathname.replace('/api/v2', ''), method = init?.method ?? 'GET';
    calls.push({ method, path, query: url.searchParams, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (refuse?.(method, path)) return answer({ err: 'Status not found' }, 400);
    const [, kind, id, rest] = path.split('/');
    if (kind === 'list' && !rest) return LISTS[id] ? answer({ id, statuses: LISTS[id] }) : answer({ err: 'List not found' }, 404);
    if (kind === 'list') return method === 'POST' ? answer({ id: 'new', url: 'https://ticket' }) : answer({ tasks: [] });
    if (rest === 'comment') return answer(method === 'GET' ? { comments: [] } : {});
    return tasks[id] ? answer(tasks[id]) : answer({}, 404);
  }));
  vi.mocked(fetchEmailByMessageId).mockResolvedValue({ messageId: 'm-1', threadId: 't-1', subject: 'Subject', from: 'A', fromEmail: 'a@example.com', body: 'Body', sender: { brand: 'compass' } } as any);
  vi.mocked(createEmailDraft).mockImplementation(async input => {
    await input.beforeDelivery?.();
    return { delivery: 'draft', autoSent: false, draftId: 'd-1', draftUrl: 'https://draft', toEmail: 'a@example.com', subject: 'Re: Subject', body: 'Hello' };
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env['CLICKUP_API_TOKEN']; });

const statuses = () => import('../src/clickup/statuses');
const webhook = () => import('../src/clickup/webhook');
const save = async (input: unknown) => (await statuses()).saveStatusMeanings(input);

/** Moves a ticket that came from an email, runs the sweep, and gives back what the draft writer was told. */
async function move(listId: string, status: string, tags: string[] = []) {
  tasks['task-1'] = { id: 'task-1', name: 'Task', status: { status, type: LISTS[listId].find(s => s.status === status)?.type }, list: { id: listId, name: listId }, tags: tags.map(name => ({ name })) };
  await fs.current.db.collection('classifications').doc('c-1').set({ taskId: 'task-1', messageId: 'm-1' });
  const { handleClickUpWebhook, runCompletionDraftSweep } = await webhook();
  vi.mocked(createEmailDraft).mockClear();
  await handleClickUpWebhook({ event: 'taskStatusUpdated', task_id: 'task-1' } as any);
  await runCompletionDraftSweep();
  return vi.mocked(createEmailDraft).mock.calls.map(([input]) => input.ticketStatusAtCallTime);
}

describe('with nothing saved', () => {
  it('drafts at the brand\'s own statuses, or everyone\'s, and says the status by its name', async () => {
    expect(await move('website', 'in progress')).toEqual([]);
    expect(await move('website', 'validate')).toEqual(['validate']);
    expect(await move('records', 'released')).toEqual([]);
    expect(await move('portal', 'Veröffentlicht')).toEqual([]);
  });

  it('picks the same triggers as before, with the direct-release tag first', async () => {
    const { resolveDraftTriggers } = await webhook();
    const map = { a: { clickupListId: 'website', brandId: 'harbor' }, b: { clickupListId: 'records', brandId: 'compass' } };
    expect(resolveDraftTriggers([], 'website', cfg, map)).toEqual({ triggerStatuses: ['validate', 'deployed'], isDirectRelease: false });
    expect(resolveDraftTriggers([], 'records', cfg, map)).toEqual({ triggerStatuses: ['in review', 'complete'], isDirectRelease: false });
    expect(resolveDraftTriggers([], '', cfg, map).triggerStatuses).toEqual(['in review', 'complete']);
    expect(resolveDraftTriggers([{ name: DIRECT_RELEASE_TAG }], 'website', cfg, map)).toEqual({ triggerStatuses: ['deployed'], isDirectRelease: true });
    expect(resolveDraftTriggers([], 'website', { ...cfg, perBrandDraftTriggers: { harbor: [] } }, map).triggerStatuses).toEqual([]);
  });

  it('looks for a ticket in the three statuses it always did, and closes with "Closed"', async () => {
    const { closeTask, editOrCreateTask } = await import('../src/clickup/actions');
    await editOrCreateTask({ body: '' } as any, { list: 'pm-website', task: { title: 'Update the footer link', description: '' } } as any).catch(() => undefined);
    expect(calls.find(c => c.path === '/list/website/task')?.query.getAll('statuses[]')).toEqual(['open', 'in progress', 'in review']);
    calls = [];
    await closeTask('task-1').catch(() => undefined);
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/task/task-1', body: { status: 'Closed' } });
  });

  it('starts the page from the statuses that draft today, in the list\'s own order', async () => {
    const [website, records, portal] = await (await statuses()).statusPage();
    expect(website).toMatchObject({ saved: false, draftsNow: ['validate', 'deployed'], draftOn: ['ready'] });
    expect(website.statuses.map(s => [s.name, s.meaning, s.suggested])).toEqual([
      ['to do', 'waiting', true], ['in progress', 'working', true], ['validate', 'ready', true], ['Complete', 'live', true]]);
    expect(records.draftOn).toEqual([]);
    expect(portal.statuses.map(s => s.meaning)).toEqual(['waiting', null, null, 'closed', 'closed']);
  });
});

describe('a list that skips staging', () => {
  it('drafts once the work is live, and tells the writer it is live in the words the rules know', async () => {
    await save(RECORDS);
    expect(await move('records', 'drafting')).toEqual([]);
    expect(await move('records', 'released')).toEqual(['deployed']);
  });

  it('leaves the other lists as they were', async () => {
    await save(RECORDS);
    expect(await move('website', 'validate')).toEqual(['validate']);
  });
});

describe('a list in another language', () => {
  it('drafts at the client check without saying the work is live, and again once it is', async () => {
    await save(PORTAL);
    expect(await move('portal', 'In Arbeit')).toEqual([]);
    expect(await move('portal', 'Zur Abnahme')).toEqual(['validate']);
    expect(await move('portal', 'Veröffentlicht')).toEqual(['deployed']);
    expect(await move('portal', 'Zur Abnahme')).toEqual([]);
  });

  it('holds a direct-release ticket until it is live', async () => {
    await save(PORTAL);
    expect(await move('portal', 'Zur Abnahme', [DIRECT_RELEASE_TAG])).toEqual([]);
    expect(await move('portal', 'Veröffentlicht', [DIRECT_RELEASE_TAG])).toEqual(['deployed']);
  });

  it('looks for a ticket in every open status, and closes with the list\'s own', async () => {
    await save(PORTAL);
    const { closeTask, editOrCreateTask } = await import('../src/clickup/actions');
    await editOrCreateTask({ body: '' } as any, { list: 'pm-portal', task: { title: 'Update the footer link', description: '' } } as any).catch(() => undefined);
    expect(calls.find(c => c.path === '/list/portal/task')?.query.getAll('statuses[]')).toEqual(['Offen', 'In Arbeit', 'Zur Abnahme']);
    tasks['task-9'] = { list: { id: 'portal' }, status: { status: 'In Arbeit', type: 'custom' } };
    await closeTask('task-9', 'Done');
    expect(calls.find(c => c.method === 'PUT')?.body).toEqual({ status: 'Geschlossen' });
  });

  it('knows open and finished tickets', async () => {
    await save(PORTAL);
    const { getStatusMaps, isFinished, isOpen } = await statuses();
    const map = (await getStatusMaps()).get('portal')!;
    expect(['Offen', 'Zur Abnahme', 'Veröffentlicht', 'Neu'].map(s => isOpen(map, s, false))).toEqual([true, true, false, true]);
    expect(['Offen', 'Veröffentlicht', 'Geschlossen', 'Neu', 'constructor'].map(s => isFinished(map, s))).toEqual([false, true, true, false, false]);
  });
});

describe('a reply at each ticked meaning', () => {
  const thread = () => fs.current.doc('threadContextState', 't-1')?.latestTaskStatus;

  it('says the work is under way, then that it is done, and keeps the ticket open until it is', async () => {
    await save({ ...RECORDS, draftOn: ['working', 'live'] });
    expect(await move('records', 'drafting')).toEqual(['in progress']);
    expect(thread()).toBeUndefined();
    expect(await move('records', 'released')).toEqual(['deployed']);
    expect(thread()).toBe('closed');
  });

  it('writes once for two statuses that mean the same, and still says when it goes live', async () => {
    LISTS['staged'] = ['validate', 'approved', 'deployed'].map((status, orderindex) => ({ status, type: 'custom', orderindex, color: '#123456' }));
    await fs.current.db.collection('clickupLists').doc('pm-staged').set({ displayName: 'Staged', brandId: 'harbor', clickupListId: 'staged', sortOrder: 9 });
    await save({ listId: 'staged', draftOn: ['ready', 'live'], statuses: [
      { status: 'validate', meaning: 'ready' }, { status: 'approved', meaning: 'ready' }, { status: 'deployed', meaning: 'live' }] });
    expect(await move('staged', 'validate')).toEqual(['validate']);
    expect(await move('staged', 'approved')).toEqual([]);
    expect(await move('staged', 'deployed')).toEqual(['deployed']);
    expect(await move('staged', 'validate')).toEqual([]);
    delete LISTS['staged'];
  });

  it('says nothing new when a live ticket goes back to the client check', async () => {
    await save(PORTAL);
    expect(await move('portal', 'Veröffentlicht')).toEqual(['deployed']);
    expect(await move('portal', 'Zur Abnahme')).toEqual([]);
  });
});

describe('a status nobody has explained', () => {
  const partial = { ...PORTAL, statuses: PORTAL.statuses.filter(s => s.status !== 'Veröffentlicht') };

  it('never drafts, whatever its name would suggest', async () => {
    await save({ ...RECORDS, statuses: RECORDS.statuses.filter(s => s.status !== 'released') });
    cfg.draftTriggerStatuses.push('released');
    expect(await move('records', 'released')).toEqual([]);
    cfg.draftTriggerStatuses.pop();
  });

  it('is shown on the page as new', async () => {
    await save(partial);
    const portal = (await (await statuses()).statusPage()).find(list => list.listId === 'portal')!;
    expect(portal).toMatchObject({ saved: true, draftOn: ['ready', 'live'] });
    expect(portal.statuses.filter(s => s.suggested).map(s => s.name)).toEqual(['Veröffentlicht']);
  });
});

describe('catching up on missed drafts', () => {
  const missed = (closedAt: number) => [{ id: 'task-1', name: 'Task', status: { status: 'released' }, list: { id: 'records' }, tags: [], date_closed: String(closedAt) }];
  const run = async (closedAt: number) => {
    await fs.current.db.collection('classifications').doc('c-1').set({ taskId: 'task-1', messageId: 'm-1' });
    const { runCatchUp } = await import('../src/clickup/catchup');
    return runCatchUp(missed(closedAt) as any, { recencyDays: 7, cap: 5, dryRun: false, nowMs: Date.now() + 60_000 } as any);
  };

  it('goes by the meaning for a ticket finished after the save', async () => {
    await save(RECORDS);
    expect(await run(Date.now() + 1000)).toMatchObject([{ fired: true }]);
    expect(vi.mocked(createEmailDraft).mock.calls[0][0].ticketStatusAtCallTime).toBe('deployed');
  });

  it('writes to nobody about a ticket finished before the save', async () => {
    await save(RECORDS);
    expect(await run(Date.now() - 60_000)).toMatchObject([{ fired: false, reason: 'closed-before-meanings-saved' }]);
    expect(createEmailDraft).not.toHaveBeenCalled();
  });
});

describe('closing a ticket', () => {
  beforeEach(() => { tasks['task-1'] = { list: { id: 'website' }, status: { status: 'in progress', type: 'custom' } }; });

  it('fails when ClickUp refuses, and still posts the comment', async () => {
    refuse = method => method === 'PUT';
    const { closeTask } = await import('../src/clickup/actions');
    await expect(closeTask('task-1', 'Handled')).rejects.toThrow(/did not close the ticket \(400, status "Closed"\)/);
    expect(calls.some(c => c.path === '/task/task-1/comment')).toBe(true);
  });

  it('is no failure when the ticket was closed already', async () => {
    refuse = method => method === 'PUT';
    tasks['task-1'].status = { status: 'Complete', type: 'closed' };
    const { closeTask } = await import('../src/clickup/actions');
    await expect(closeTask('task-1')).resolves.toBeUndefined();
  });

  it('is no failure when only the comment was refused', async () => {
    refuse = (_, path) => path.endsWith('/comment');
    const { closeTask } = await import('../src/clickup/actions');
    await expect(closeTask('task-1', 'Handled')).resolves.toBeUndefined();
  });
});

describe('reading and saving', () => {
  it('reads each list once until asked again, and shows what is saved when ClickUp cannot be read', async () => {
    await save(PORTAL);
    const { statusPage } = await statuses();
    await statusPage(); await statusPage();
    expect(calls.filter(c => c.path === '/list/portal')).toHaveLength(1);
    refuse = (_, path) => path === '/list/portal';
    const portal = (await statusPage(true)).find(list => list.listId === 'portal')!;
    expect(portal.error).toContain('400');
    expect(portal.statuses).toHaveLength(5);
  });

  it.each([
    ['a meaning it does not know', { ...RECORDS, statuses: [{ status: 'queued', meaning: 'paused' }] }],
    ['nothing', { ...RECORDS, statuses: [] }],
    ['the same status twice', { ...RECORDS, statuses: [{ status: 'Queued', meaning: 'waiting' }, { status: 'queued', meaning: 'live' }] }],
    ['a list that is not set up', { ...RECORDS, listId: 'elsewhere' }],
    ['a path for a list', { ...RECORDS, listId: 'a/b' }],
  ])('refuses %s', async (_, input) => {
    const { saveStatusMeanings, StatusMeaningsRejected } = await statuses();
    await expect(saveStatusMeanings(input)).rejects.toBeInstanceOf(StatusMeaningsRejected);
    expect(fs.current.docs?.('clickupStatusMeanings') ?? []).toHaveLength(0);
  });

  it('goes back to the names when the meanings are removed', async () => {
    await save(RECORDS);
    await (await statuses()).forgetStatusMeanings('records');
    expect(await move('records', 'released')).toEqual([]);
    expect((await (await statuses()).getStatusMaps()).size).toBe(0);
  });
});
