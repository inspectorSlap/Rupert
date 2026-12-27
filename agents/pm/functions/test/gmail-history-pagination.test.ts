import { describe, it, expect } from 'vitest';
import { _drainHistoryPages, _collectAddedMessageIds, HistoryPage } from '../src/gmail/reader';

const page = (
  msgs: Array<{ id?: string | null; threadId?: string | null }>,
  nextPageToken?: string,
): HistoryPage => ({
  history: msgs.map(m => ({ messagesAdded: [{ message: { id: m.id, threadId: m.threadId } }] })),
  ...(nextPageToken ? { nextPageToken } : {}),
});

describe('gmail history pagination', () => {
  it('drains page-2+ messages (the regression)', async () => {
    const p1 = page([{ id: 'm1', threadId: 't1' }, { id: 'm2', threadId: 't2' }], 'tok1');
    const p2 = page([{ id: 'm3', threadId: 't3' }]);
    const drained = await _drainHistoryPages(async (tok) => (tok === 'tok1' ? p2 : p1));
    const ids = drained.map(r => r.messageId);
    expect(ids).toContain('m1');
    expect(ids).toContain('m2');
    expect(ids).toContain('m3');
    expect(drained.length).toBe(3);
  });

  it('single page = exactly one list call (no needless paging)', async () => {
    let calls = 0;
    const single = await _drainHistoryPages(async () => { calls++; return page([{ id: 'a', threadId: 'ta' }]); });
    expect(single).toHaveLength(1);
    expect(single[0].messageId).toBe('a');
    expect(calls).toBe(1);
  });

  it('dedups a message recurring across records/pages', () => {
    const deduped = _collectAddedMessageIds([
      page([{ id: 'x', threadId: 'tx' }, { id: 'x', threadId: 'tx' }]),
      page([{ id: 'x', threadId: 'tx' }]),
    ]);
    expect(deduped).toHaveLength(1);
  });

  it('skips records missing id/threadId, keeps valid', () => {
    const partial = _collectAddedMessageIds([
      { history: [{ messagesAdded: [{ message: { id: 'no-thread' } }, { message: { id: 'y', threadId: 'ty' } }] }] },
    ]);
    expect(partial).toHaveLength(1);
    expect(partial[0].messageId).toBe('y');
  });

  it('empty history → empty', async () => {
    expect(await _drainHistoryPages(async () => ({}))).toHaveLength(0);
    expect(_collectAddedMessageIds([])).toHaveLength(0);
  });
});
