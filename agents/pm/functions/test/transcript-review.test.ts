import { randomUUID, webcrypto } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { hostingScript } from './helpers/installation';

const script = hostingScript(['clock', 'transcript']);

it('restores the submitted IDs and files in a new tab and completes only the confirmed item', async () => {
  const rows = new Map<string, unknown>();
  const callable = vi.fn()
    .mockResolvedValueOnce({ data: { results: [
      { itemId: 'first', status: 'complete', taskId: 'task-1', taskUrl: 'https://app.clickup.com/t/task-1' },
      {
        itemId: 'second', status: 'partial', taskId: 'task-2', message: 'The task exists.',
        attachments: [
          { filename: 'first.png', status: 'uploaded' },
          { filename: 'second.png', status: 'failed', error: 'Retry the missing file.' },
        ],
      },
    ] } })
    .mockResolvedValueOnce({ data: { results: [{ itemId: 'second', status: 'complete', taskId: 'task-2' }] } });

  function page() {
    const nodes = new Map<string, { style: Record<string, string>; textContent: string }>();
    const window = {};
    const context = createContext({
      window,
      document: {
        addEventListener: () => {},
        getElementById: (id: string) => {
          if (['tr-brand-groups', 'tr-nearmiss-list', 'tr-completed-wrap'].includes(id)) return null;
          if (!nodes.has(id)) nodes.set(id, { style: {}, textContent: '' });
          return nodes.get(id);
        },
      },
      firebase: {
        auth: () => ({ currentUser: { uid: 'operator' } }),
        functions: () => ({ httpsCallable: () => callable }),
      },
      TextEncoder,
      IDBKeyRange: { bound: (from: unknown[], to: unknown[]) => ({ from, to }) },
      fixtureCheckpoint: async (
        _mode: string,
        apply: (store: unknown) => unknown,
        read = (request: { result?: unknown }) => request.result,
      ) => read({ result: apply({
        get: (key: string) => structuredClone(rows.get(key)),
        put: (value: unknown, key: string) => rows.set(key, structuredClone(value)),
        delete: (key: string) => rows.delete(key),
        index: () => ({
          openCursor: ({ from }: { from: [string] }) => {
            const value = [...rows.values()].map(row => row as { owner: string; savedAt: number })
              .filter(row => row.owner === from[0]).sort((a, b) => b.savedAt - a.savedAt)[0];
            return value ? { value: structuredClone(value) } : null;
          },
        }),
      }) }),
    });
    runInContext(script, context);
    const run = (source: string) => runInContext(source, context);
    run('_checkpoint = fixtureCheckpoint; window.loadTranscriptTab = () => {};');
    return { run, nodes };
  }

  const initial = page();
  initial.run(`
    _sessionId = 'session-1';
    _selectedListKeys = _reviewListKeys = new Set(['fixture']);
    _recommended = ['first', 'second'].map(id => ({ id, title: 'Same title', description: 'Approved', confidence: 0.8 }));
    _approved = new Set(['first', 'second']);
    _itemAttachments.set('second', [
      { filename: 'first.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,YQ==' },
      { filename: 'second.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,Yg==' },
    ]);
  `);
  await initial.run("window._pushTranscriptGroup('fixture')");
  expect(initial.nodes.get('tr-error')?.textContent).toContain('1 complete. 1 still need attention');
  expect(initial.run('_recommended.map(item => item.id)')).toEqual(['second']);
  expect(initial.run('_itemHtml(_recommended[0])')).toContain('1 of 2 attachments uploaded');
  expect(initial.run('_itemHtml(_recommended[0])')).toContain('second.png. Retry the missing file.');

  const reloaded = page();
  await reloaded.run("window._trToggleUpload()");
  expect(reloaded.run('_recommended.map(item => item.id)')).toEqual(['second']);
  await reloaded.run("window._pushTranscriptGroup('fixture')");
  expect(callable).toHaveBeenNthCalledWith(2, {
    sessionId: 'session-1', listKey: 'fixture',
    items: [{
      itemId: 'second', title: 'Same title', description: 'Approved', priority: 3, confidence: 0.8,
      attachments: [
        { filename: 'first.png', mimeType: 'image/png', data: 'YQ==' },
        { filename: 'second.png', mimeType: 'image/png', data: 'Yg==' },
      ],
    }],
  });
  expect(rows.size).toBe(0);
});

it('calculates the byte budget before locking approved items', () => {
  const context = createContext({ window: {}, document: { addEventListener: () => {} }, TextEncoder });
  runInContext(script, context);
  const result = runInContext(`
    _sessionId = 'session-1';
    const items = ['first', 'second'].map(id => ({ id, title: 'Title', description: 'Approved' }));
    for (const item of items) {
      _itemAttachments.set(item.id, [{
        filename: 'image.png', mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,' + 'Y'.repeat(5 * 1024 * 1024),
      }]);
    }
    const one = _pushBatch(items, 'fixture');
    const held = { ...items[0], submittedListKey: 'fixture', pushOutcome: { status: 'held' } };
    const editable = { ...items[1], submittedListKey: 'fixture', pushOutcome: { status: 'retry', editToken: 'edit-1' } };
    ({
      ids: one.selected.map(item => item.id),
      locks: [_itemLocked(held), _itemLocked(editable), _itemLocked({ ...editable, editInFlight: true })],
      editToken: _pushPayload(editable).editToken,
    })
  `, context);
  expect(result).toEqual({ ids: ['first'], locks: [true, false, true], editToken: 'edit-1' });
});

it('reuses a fresh analysis generation after a retry or tab reload, and rotates it after success', async () => {
  const values = new Map<string, string>();
  function page() {
    const checkbox = { checked: true };
    const context = createContext({
      window: {}, TextEncoder, crypto: { subtle: webcrypto.subtle, randomUUID },
      document: { addEventListener: () => {}, getElementById: () => checkbox },
      firebase: { auth: () => ({ currentUser: { uid: 'operator' } }) },
      sessionStorage: {
        getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
    runInContext(script, context);
    runInContext("_reviewListKeys = new Set(['a', 'b'])", context);
    return { checkbox, evaluate: (expression: string) => runInContext(expression, context) };
  }
  const initial = page();
  const first = await initial.evaluate("_freshAnalysisOptions('same text')");
  expect((await initial.evaluate("_freshAnalysisOptions('same text')")).forceGeneration).toBe(first.forceGeneration);
  const reloaded = page();
  expect((await reloaded.evaluate("_freshAnalysisOptions('same text')")).forceGeneration).toBe(first.forceGeneration);
  reloaded.evaluate(`_finishFreshAnalysis({ forceGeneration: '${first.forceGeneration}' })`);
  expect(reloaded.checkbox.checked).toBe(false);
  reloaded.checkbox.checked = true;
  expect((await reloaded.evaluate("_freshAnalysisOptions('same text')")).forceGeneration).not.toBe(first.forceGeneration);
});
