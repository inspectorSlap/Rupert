import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { getOrCreateTranscriptAnalysis } from '../src/transcript/analysis-session';
import type { TranscriptAnalysis } from '../src/transcript/processor';
import { pushTranscriptItems } from '../src/transcript/push';
import { transcriptTransactionFixture } from './helpers/transcript-transaction-fixture';

const mocks = vi.hoisted(() => ({ db: vi.fn(), lists: vi.fn(), assignees: vi.fn(), titles: vi.fn() }));
vi.mock('../src/platform/whereabouts', () => ({ findOperator: async () => {}, learnZones: async () => {} }));
vi.mock('firebase-admin/firestore', async original => ({
  ...await original<typeof import('firebase-admin/firestore')>(), getFirestore: mocks.db,
}));
vi.mock('../src/firestore/db', () => ({ getClickUpListsMap: mocks.lists }));
vi.mock('../src/transcript/duplicate-guard', async original => ({
  ...await original<typeof import('../src/transcript/duplicate-guard')>(), getOpenTaskTitles: mocks.titles,
}));
vi.mock('../src/clickup/actions', () => ({ resolveAssigneeIds: mocks.assignees }));
vi.mock('firebase-functions/logger', () => ({ error: vi.fn() }));

const fdb = transcriptTransactionFixture();
const fetchMock = vi.fn<typeof fetch>();
const listUrl = 'https://api.clickup.com/api/v2/list/list-1/task';
const attachmentUrl = 'https://api.clickup.com/api/v2/task/task-1/attachment';
const item = { itemId: 'item-1', title: 'A title', description: 'Item description', priority: 3 };
const request = (items: unknown[] = [item], sessionId = 'session-1') => ({
  auth: { uid: 'operator-1', token: {
    email: 'robin.personal@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' },
  }},
  data: { sessionId, items, listKey: 'fixture' },
} as CallableRequest);
const push = (items?: unknown[], sessionId?: string) => pushTranscriptItems.run(request(items, sessionId));
const receipt = (id = 'task-1') => Response.json({ id });

beforeEach(() => {
  fdb.reset();
  fdb.seedReview('session-1', 'operator-1', ['item-1', 'item-2']);
  fdb.seedReview('session-2', 'operator-1', ['item-1']);
  mocks.db.mockReturnValue(fdb.db);
  mocks.lists.mockReset().mockResolvedValue({ fixture: { clickupListId: 'list-1' } });
  mocks.assignees.mockResolvedValue([]);
  mocks.titles.mockReset().mockResolvedValue(new Map());
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('CLICKUP_API_TOKEN', 'test-token');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('approved transcript operations', () => {
  it('commits one owner across competing transactions and returns the same task for replay', async () => {
    let resolveProvider!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveProvider = resolve; }));
    const a = push();
    const b = push();
    const busy = await Promise.race([a, b]);
    expect(busy.results[0]).toMatchObject({ itemId: 'item-1', status: 'busy' });
    expect(fdb.conflicts).toBe(1);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    resolveProvider(receipt());
    const pair = await Promise.all([a, b]);
    expect(pair.some(report => report.results[0].status === 'complete')).toBe(true);
    expect((await push()).results[0]).toMatchObject({ status: 'complete', taskId: 'task-1' });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(listUrl, expect.objectContaining({ method: 'POST' }));
    expect(fdb.documents('classifications')).toHaveLength(1);
    expect(fdb.documents('transcriptPushLog')).toHaveLength(1);
  });

  it('allows separate approvals within one session and catches a matching title across sessions', async () => {
    fetchMock.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(receipt('task-2')).mockResolvedValueOnce(receipt('task-3'));
    const first = await push([item, { ...item, itemId: 'item-2', confidence: 0.6 }]);
    expect(first.created.map(row => row.taskId).sort()).toEqual(['task-1', 'task-2']);
    const duplicate = (await push([item], 'session-2')).results[0];
    expect(duplicate).toMatchObject({ status: 'duplicate', taskId: 'task-2', editToken: expect.any(String) });
    expect((await push([{ ...item, title: 'Distinct title', editToken: duplicate.editToken }], 'session-2')).created[0].taskId).toBe('task-3');
    expect(fdb.documents('transcriptPushLog').find(row => row.itemId === 'item-2')?.confidence).toBe(0.6);
    expect(fetchMock.mock.calls.every(([url]) => url === listUrl)).toBe(true);
  });

  it('checks known HTTP rejection and retries only missing files against the saved task', async () => {
    const uploads: string[] = [];
    fetchMock.mockImplementation(async (url, opts) => {
      if (url === listUrl) return receipt();
      expect(url).toBe(attachmentUrl);
      expect(fdb.documents('transcriptPushOperations')[0].task).toMatchObject({ taskId: 'task-1' });
      const file = (opts?.body as FormData).get('attachment') as File;
      const repeat = uploads.includes(file.name);
      uploads.push(file.name);
      if (!repeat && file.name === 'http.png') return new Response(null, { status: 429 });
      return new Response(null, { status: 200 });
    });
    const attachments = ['success.png', 'http.png'].map(filename => ({
      filename, mimeType: 'image/png', data: 'YmVlcA==',
    }));
    const input = [{ ...item, attachments }];
    const first = await push(input);
    expect(first.count).toBe(0);
    expect(first.results[0]).toMatchObject({
      status: 'partial', taskId: 'task-1', attachments: [
        { status: 'uploaded' }, { status: 'failed', error: expect.stringContaining('429') },
      ],
    });
    expect(fdb.documents('classifications')).toHaveLength(1);
    expect(fdb.documents('transcriptPushLog')).toHaveLength(0);
    mocks.lists.mockRejectedValueOnce(new Error('ClickUp list config is unavailable'));
    expect((await push(input)).results[0]).toMatchObject({ status: 'complete', taskId: 'task-1' });
    expect(uploads).toEqual(['success.png', 'http.png', 'http.png']);
    expect(mocks.lists).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.filter(([url]) => url === listUrl)).toHaveLength(1);
    expect(fdb.documents('classifications')).toHaveLength(1);
    expect(fdb.documents('transcriptPushLog')).toHaveLength(1);
  });

  it.each([
    () => Promise.reject(new TypeError('network interrupted')),
    () => Promise.resolve(new Response(null, { status: 503 })),
  ])('holds uncertain attachment outcomes with the existing task and skips their upload on replay', async response => {
    const input = [{ ...item, attachments: [{ filename: 'uncertain.png', mimeType: 'image/png', data: 'YQ==' }] }];
    fetchMock.mockResolvedValueOnce(receipt()).mockImplementationOnce(response);
    const first = (await push(input)).results[0];
    expect(first).toMatchObject({
      status: 'partial', taskId: 'task-1',
      attachments: [{ status: 'uncertain', error: expect.stringContaining('Check the task') }],
    });
    expect((await push(input)).results[0]).toEqual(first);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([listUrl, attachmentUrl]);
  });

  it('keeps the task ID when an upload receipt cannot be saved and never reuploads that file', async () => {
    const input = [{ ...item, attachments: [{ filename: 'interrupted.png', mimeType: 'image/png', data: 'YQ==' }] }];
    fdb.failNextCommitMatching(row => {
      const files = row.attachments as { status: string }[] | undefined;
      return files?.[0]?.status === 'uploaded';
    });
    fetchMock.mockResolvedValueOnce(receipt()).mockImplementationOnce(async () => {
      expect(fdb.documents('transcriptPushOperations')[0].attachments).toMatchObject([{ status: 'uploading' }]);
      return new Response(null, { status: 200 });
    });
    expect((await push(input)).results[0]).toMatchObject({
      status: 'partial', taskId: 'task-1', attachments: [{ status: 'uploading' }],
    });
    expect((await push(input)).results[0]).toMatchObject({ status: 'busy', taskId: 'task-1' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 91_000);
    expect((await push(input)).results[0]).toMatchObject({
      status: 'partial', taskId: 'task-1', attachments: [{ status: 'uncertain' }],
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([listUrl, attachmentUrl]);
  });

  it.each([
    () => Promise.reject(new TypeError('network interrupted')),
    () => Promise.resolve(new Response(null, { status: 503 })),
    () => Promise.resolve(Response.json({})),
  ])('holds uncertain task creation across replays', async response => {
    fetchMock.mockImplementationOnce(response);
    expect((await push()).results[0]).toMatchObject({ status: 'held', taskId: null });
    expect((await push()).results[0]).toMatchObject({ status: 'held', taskId: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('holds a stale creation without taking over its provider write', async () => {
    let resolveProvider!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveProvider = resolve; }));
    const running = push();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 91_000);
    expect((await push()).results[0]).toMatchObject({ status: 'held' });
    resolveProvider(receipt());
    await running;
    expect((await push()).results[0]).toMatchObject({ status: 'held' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows retry after a known rejection or setup failure and holds changed payloads', async () => {
    mocks.lists.mockRejectedValueOnce(new Error('No lists'));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 })).mockResolvedValueOnce(receipt());
    expect((await push()).results[0]).toMatchObject({ status: 'retry' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await push()).results[0]).toMatchObject({ status: 'retry' });
    expect((await push([{ ...item, description: 'Changed' }])).results[0]).toMatchObject({ status: 'retry' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await push()).results[0]).toMatchObject({ status: 'complete' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reuses the canonical analysis and ClickUp operation after reanalysis, even with changed approved details', async () => {
    const analyzed = {
      recommended: [{ ...item, id: 'first-model-id' }], nearMiss: [],
      totalExtracted: 1, transcriptLength: 12,
    } as unknown as TranscriptAnalysis;
    const analyze = vi.fn().mockResolvedValue(analyzed);
    const first = await getOrCreateTranscriptAnalysis('operator-1', 'Transcript\r\nend ', ['list-1'], analyze);
    const variation = vi.fn().mockResolvedValue({ ...analyzed, recommended: [] });
    const again = await getOrCreateTranscriptAnalysis('operator-1', 'Transcript\nend', ['list-1'], variation);
    expect(again).toEqual(first);
    expect(variation).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(receipt());
    const itemId = first.recommended[0].id;
    const created = (await push([{ ...item, itemId }], first.sessionId)).results[0];
    const replay = (await push([{ ...item, itemId, title: 'Different review wording' }], again.sessionId)).results[0];
    expect(replay).toEqual(created);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(push([{ ...item, itemId }], 'fabricated-session')).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(push([{ ...item, itemId: 'fabricated-item' }], first.sessionId)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('converges concurrent competing analyses on one extraction', async () => {
    const analyze = (title: string) => async () => ({
      recommended: [{ ...item, title, id: title }], nearMiss: [],
      transcriptLength: 1, totalExtracted: 1,
    } as unknown as TranscriptAnalysis);
    const [first, second] = await Promise.all([
      getOrCreateTranscriptAnalysis('operator-1', 'Same source', ['list-1'], analyze('first')),
      getOrCreateTranscriptAnalysis('operator-1', 'Same source', ['list-1'], analyze('second')),
    ]);
    expect(first).toEqual(second);
    expect(fdb.conflicts).toBe(1);
  });

  it('scopes normalized cache hits to list IDs and pins the selected forced generation', async () => {
    const analyze = vi.fn(async () => ({
      recommended: [{ ...item, id: 'model-id' }], nearMiss: [], totalExtracted: 1, transcriptLength: 1,
    } as unknown as TranscriptAnalysis));
    const first = await getOrCreateTranscriptAnalysis('operator', 'Text', ['b', 'a', 'b'], analyze);
    const same = await getOrCreateTranscriptAnalysis('operator', 'Text', [' a ', 'b'], analyze);
    expect(same.sessionId).toBe(first.sessionId);
    expect(analyze).toHaveBeenCalledTimes(1);
    const alternateList = await getOrCreateTranscriptAnalysis('operator', 'Text', ['c'], analyze);
    expect(alternateList.sessionId).not.toBe(first.sessionId);
    const force = randomUUID();
    const forced = await getOrCreateTranscriptAnalysis('operator', 'Text', ['a', 'b'], analyze, force);
    expect(forced.sessionId).not.toBe(first.sessionId);
    expect((await getOrCreateTranscriptAnalysis('operator', 'Text', ['b', 'a'], analyze, force)).sessionId).toBe(forced.sessionId);
    expect((await getOrCreateTranscriptAnalysis('operator', 'Text', ['a', 'b'], analyze)).sessionId).toBe(forced.sessionId);
    expect(analyze).toHaveBeenCalledTimes(3);
  });

  it('expires saved generations before background cleanup and allocates a different session on reanalysis', async () => {
    const analyze = vi.fn(async () => ({
      recommended: [{ ...item, id: 'model-id' }], nearMiss: [], totalExtracted: 1, transcriptLength: 1,
    } as unknown as TranscriptAnalysis));
    const force = randomUUID();
    const first = await getOrCreateTranscriptAnalysis('operator-1', 'Text', ['list-1'], analyze, force);
    vi.spyOn(Date, 'now').mockReturnValue(first.expiresAtMs + 1);
    const submitted = [{ ...item, itemId: first.recommended[0].id }];
    await expect(push(submitted, first.sessionId)).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(getOrCreateTranscriptAnalysis('operator-1', 'Text', ['list-1'], analyze, force))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    expect(analyze).toHaveBeenCalledTimes(1);
    const latest = await getOrCreateTranscriptAnalysis('operator-1', 'Text', ['list-1'], analyze);
    expect(latest.sessionId).not.toBe(first.sessionId);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resumes an accepted task after review TTL deletes the analysis document', async () => {
    const source = await getOrCreateTranscriptAnalysis('operator-1', 'Expiring source', ['list-1'], async () => ({
      recommended: [{ ...item, id: 'model-id' }], nearMiss: [], totalExtracted: 1, transcriptLength: 1,
    } as unknown as TranscriptAnalysis));
    const submitted = [{ ...item, itemId: source.recommended[0].id, attachments: [{
      filename: 'pending.png', mimeType: 'image/png', data: 'YQ==',
    }] }];
    fetchMock.mockResolvedValueOnce(receipt())
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await push(submitted, source.sessionId)).results[0]).toMatchObject({ status: 'partial', taskId: 'task-1' });
    fdb.delete('transcriptAnalyses', source.sessionId);
    expect((await push(submitted, source.sessionId)).results[0]).toMatchObject({ status: 'complete', taskId: 'task-1' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([listUrl, attachmentUrl, attachmentUrl]);
  });

  it('serializes matching titles across different concurrent sessions', async () => {
    let finish!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = push();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const second = await push([item], 'session-2');
    expect(second.results[0]).toMatchObject({ status: 'busy' });
    finish(receipt());
    await first;
    expect((await push([item], 'session-2')).results[0]).toMatchObject({ status: 'duplicate', taskId: 'task-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks a re-export from creating an existing open title even when no session receipt existed', async () => {
    mocks.titles.mockResolvedValue(new Map([['a title', [{ name: 'A title', id: 'already-open' }]]]));
    const duplicate = (await push([{ ...item, title: '  A  TITLE ' }], 'session-2')).results[0];
    expect(duplicate).toMatchObject({ status: 'duplicate', taskId: 'already-open', editToken: expect.any(String) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('holds a matching title after an ambiguous result across different sessions', async () => {
    fetchMock.mockRejectedValueOnce(new Error('write result lost'));
    expect((await push()).results[0]).toMatchObject({ status: 'held' });
    expect((await push([item], 'session-2')).results[0]).toMatchObject({
      status: 'retry', message: expect.stringContaining('unconfirmed'), editToken: expect.any(String),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed on a provider title lookup failure', async () => {
    mocks.titles.mockRejectedValueOnce(new Error('failed lookup'));
    expect((await push()).results[0]).toMatchObject({ status: 'retry', message: expect.stringContaining('duplicates') });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows content correction after a definitive 400 and preserves the accepted operation', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 })).mockResolvedValueOnce(receipt());
    const rejected = (await push()).results[0];
    expect(rejected).toMatchObject({ status: 'retry', editToken: expect.any(String) });
    const edited = { ...item, title: 'Corrected', editToken: rejected.editToken };
    expect((await push([edited])).results[0]).toMatchObject({ status: 'complete', title: 'Corrected', taskId: 'task-1' });
    expect((await push()).results[0]).toMatchObject({ status: 'complete', title: 'Corrected', taskId: 'task-1' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never lets an edit overwrite a held result from an uncertain ClickUp write', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 400 })).mockRejectedValueOnce(new Error('ambiguous'));
    const { editToken } = (await push()).results[0];
    expect((await push([{ ...item, title: 'Corrected', editToken }])).results[0]).toMatchObject({ status: 'held', editToken: null });
    expect((await push([{ ...item, title: 'Try again', editToken }])).results[0]).toMatchObject({ status: 'held' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects oversized attachments and requests before task creation', async () => {
    const large = { filename: 'image.png', mimeType: 'image/png', data: Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64') };
    await expect(push([{ ...item, attachments: [large] }])).rejects.toMatchObject({
      code: 'invalid-argument', message: 'Each attachment can be up to 4 MiB.',
    });
    const allowed = { ...large, data: Buffer.alloc(4 * 1024 * 1024).toString('base64') };
    await expect(push([{ ...item, attachments: [allowed, allowed] }])).rejects.toMatchObject({
      code: 'invalid-argument', message: expect.stringContaining('8 MiB'),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fdb.documents('transcriptPushOperations')).toHaveLength(0);
  });

  it('rejects duplicate operation IDs within the request before creating tasks', async () => {
    await expect(push([item, { ...item, title: 'Other title' }])).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
