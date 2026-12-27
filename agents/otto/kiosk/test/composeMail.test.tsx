import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ComposeView } from '../src/components/ComposeView';
import { MessageRow } from '../src/components/MessageRow';
import { alternateComposeKey, loadComposeMail, saveComposeMail, submitComposeMail, type ComposeMailDraft } from '../src/lib/composeMail';
import { threadReply, toThreads } from '../src/lib/threads';
import { mapMessage } from '../src/store/otto';
import type { Message, ParentMailReceipt } from '../src/types';

vi.mock('../src/firebase', () => ({}));

const draft: ComposeMailDraft = {
  to: 'both',
  body: 'I finished my checklist.',
  reply: { conversationId: 'conversation-1', replyToMessageId: 'message-2' },
};
const operationId = '10000000-0000-4000-8000-000000000000';
const key = 'fixture-owner:message';
const accepted: ParentMailReceipt = {
  messageId: operationId, status: 'accepted', delivered: true, recipients: { dad: 'accepted', mom: 'accepted' },
};
function fakeStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (id: string) => entries.get(id) ?? null,
    setItem: (id: string, value: string) => { entries.set(id, value); },
  };
}

describe('kiosk mail delivery', () => {
  it('publishes pending with a persisted ID before awaiting acceptance, then clears only the matching draft', async () => {
    const storage = fakeStorage();
    let resolve!: (value: ParentMailReceipt) => void;
    const sender = vi.fn(() => new Promise<ParentMailReceipt>(finish => { resolve = finish; }));
    const pending = vi.fn();
    const delivery = submitComposeMail({ draft, key, storage, method: 'chat', send: sender, pending, newOperation: () => operationId });
    expect(pending).toHaveBeenCalledWith(expect.objectContaining({ operationId, body: draft.body }));
    expect(pending.mock.calls[0][0].receipt).toBeUndefined();
    expect(loadComposeMail(storage, key)).toMatchObject({ operationId, body: draft.body });
    expect(sender).toHaveBeenCalledExactlyOnceWith({
      operationId, to: 'both', urgency: 'normal', method: 'chat', body: draft.body,
      conversationId: 'conversation-1', replyToMessageId: 'message-2',
    });
    resolve(accepted);
    expect((await delivery).receipt).toEqual(accepted);
    expect(loadComposeMail(storage, key)).toBeUndefined();
  });

  it.each([
    ['failed', { dad: 'failed', mom: 'failed' }],
    ['partial', { dad: 'accepted', mom: 'failed' }],
    ['pending', { dad: 'pending', mom: 'pending' }],
    ['unknown', { dad: 'unknown', mom: 'unknown' }],
  ] as const)('keeps the draft and operation for %s and a manually requested status check', async (status, recipients) => {
    const storage = fakeStorage();
    const send = vi.fn().mockResolvedValue({ messageId: operationId, status, delivered: false, recipients });
    const pending = vi.fn();
    const first = await submitComposeMail({ draft, key, storage, method: 'email', send, pending, newOperation: () => operationId });
    expect(first.receipt).toMatchObject({ status, delivered: false, recipients });
    const restored = loadComposeMail(storage, key)!;
    expect(restored).toMatchObject({ body: draft.body, operationId, receipt: { status } });
    expect(send).toHaveBeenCalledTimes(1);

    const newOperation = vi.fn();
    await submitComposeMail({ draft: restored, key, storage, method: 'email', send, pending, newOperation });
    expect(newOperation).not.toHaveBeenCalled();
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it('reports a lost acknowledgement as unknown, and keeps the exact payload on recovery', async () => {
    const storage = fakeStorage();
    const send = vi.fn().mockRejectedValueOnce(new Error('fixture network error')).mockResolvedValueOnce(accepted);
    const first = await submitComposeMail({ draft, key, storage, method: 'email', send, pending: vi.fn(), newOperation: () => operationId });
    expect(first.receipt?.status).toBe('unknown');
    expect(first.feedback).toContain('lost the connection');
    expect(send).toHaveBeenCalledTimes(1);
    const restored = loadComposeMail(storage, key)!;
    const confirmed = await submitComposeMail({ draft: restored, key, storage, method: 'email', send, pending: vi.fn() });
    expect(confirmed.receipt?.status).toBe('accepted');
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it('does not dispatch when storage cannot preserve the operation', async () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('fixture storage denied'); } };
    const send = vi.fn();
    await expect(submitComposeMail({ draft, key, storage, method: 'email', send, pending: vi.fn(), newOperation: () => operationId }))
      .rejects.toThrow('fixture storage denied');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { ...accepted, status: undefined },
    { ...accepted, recipients: { dad: 'accepted', mom: 'failed' } },
  ])('cannot turn a legacy or contradictory response into success', async response => {
    const storage = fakeStorage();
    const send = vi.fn().mockResolvedValue(response);
    expect((await submitComposeMail({ draft, key, storage, method: 'email', send, pending: vi.fn(), newOperation: () => operationId })).receipt?.status)
      .toBe('unknown');
  });

  it.each(['pending', 'unknown'] as const)('retains confirmed partial receipt after a late %s replay', async status => {
    const storage = fakeStorage();
    const receipt = { messageId: operationId, status: 'partial', delivered: false, recipients: { dad: 'accepted', mom: 'failed' } } as const;
    let resolve!: (value: ParentMailReceipt) => void;
    const late = submitComposeMail({
      storage, key, draft, method: 'email', send: () => new Promise(done => { resolve = done; }),
      pending: vi.fn(), newOperation: () => operationId,
    });
    const saved = loadComposeMail(storage, key)!;
    await submitComposeMail({ storage, key, draft: saved, method: 'email', send: async () => receipt, pending: vi.fn() });
    resolve({ messageId: operationId, status, delivered: false, recipients: { dad: status, mom: status } });
    expect((await late).receipt).toEqual(receipt);
    expect(loadComposeMail(storage, key)?.receipt).toEqual(receipt);
  });

  it('opens a different draft without copying or dropping the unresolved operation', async () => {
    const storage = fakeStorage();
    const unknown = await submitComposeMail({
      storage, key, draft, method: 'email', send: vi.fn().mockRejectedValue(new Error('lost')),
      pending: vi.fn(), newOperation: () => operationId,
    });
    const another = alternateComposeKey(key);
    expect(loadComposeMail(storage, another)).toBeUndefined();
    saveComposeMail(storage, another, { to: 'mom', body: 'A different message' });
    expect(loadComposeMail(storage, key)).toMatchObject(unknown);
    expect(loadComposeMail(storage, another)).toEqual({ to: 'mom', body: 'A different message' });
  });

  it('restores an existing submission instead of sending a stale parallel composer', async () => {
    const storage = fakeStorage();
    saveComposeMail(storage, key, { ...draft, operationId });
    const send = vi.fn();
    const newOperation = vi.fn();
    const restored = await submitComposeMail({
      storage, key, draft: { ...draft, body: 'Unsaved text' }, method: 'email', send, pending: vi.fn(), newOperation,
    });
    expect(restored).toEqual({ ...draft, operationId });
    expect(send).not.toHaveBeenCalled();
    expect(newOperation).not.toHaveBeenCalled();
  });

  it('keeps unresolved submissions ahead of ordinary unsent drafts in the bounded store', () => {
    const storage = fakeStorage();
    const now = 1_000_000_000;
    saveComposeMail(storage, key, { ...draft, operationId }, now);
    for (let i = 0; i < 14; i += 1) saveComposeMail(storage, `item-${i}`, draft, now + i + 1);
    expect(loadComposeMail(storage, key, now + 16)).toMatchObject({ operationId });
    expect(loadComposeMail(storage, 'item-0', now + 16)).toBeUndefined();
  });

  it('ages out and caps saved local drafts', () => {
    const storage = fakeStorage();
    const now = 1_000_000_000;
    for (let i = 0; i < 14; i += 1) saveComposeMail(storage, `item-${i}`, draft, now + i);
    expect(loadComposeMail(storage, 'item-0', now + 15)).toBeUndefined();
    expect(loadComposeMail(storage, 'item-13', now + 15)).toMatchObject({ body: draft.body });
    expect(loadComposeMail(storage, 'item-13', now + 8 * 24 * 60 * 60 * 1000)).toBeUndefined();
  });
});

describe('kiosk conversation routing', () => {
  const row = (id: string, data: Record<string, unknown>): Message => mapMessage({
    id, data: () => ({ createdAt: { toDate: () => new Date(0) }, ...data }),
  } as unknown as Parameters<typeof mapMessage>[0]);

  it.each(['mom', 'both'] as const)('preserves the stored outbound %s target before anyone replies', to => {
    const message = row('thread', { from: 'otto-device', to, conversationId: 'thread', method: 'email', body: 'Hello' });
    expect(threadReply(toThreads([message])[0])).toEqual({
      to, method: 'email', reply: { conversationId: 'thread', replyToMessageId: 'thread' },
    });
  });

  it('uses latest approved participants and replies to an invitation as email', () => {
    const messages = [
      row('thread', { from: 'otto-device', to: 'both', participants: ['dad', 'mom'], method: 'facechat', body: 'Invite' }),
      row('answer', { from: 'mom', participants: ['dad', 'mom'], conversationId: 'thread', method: 'facechat', body: 'Reply' }),
    ];
    expect(threadReply(toThreads(messages)[0])).toEqual({
      to: 'both', method: 'email', reply: { conversationId: 'thread', replyToMessageId: 'answer' },
    });
    const html = renderToStaticMarkup(<ComposeView
      method="facechat" mood="day" initialTo="both" owner={undefined} onSend={vi.fn()} onClose={vi.fn()}
    />);
    expect(html).toContain('Email a Google Meet invite to Dad and Mom.');
    expect(html).not.toMatch(/Connecting|End call|Sent to/);
  });

  it('keeps explicit missing participants and pending sends from becoming a guessed Dad reply', () => {
    const missing = row('thread', { from: 'otto-device', participants: [], to: 'dad' });
    const pending = row('other', { from: 'otto-device', participants: ['mom'], deliveryStatus: 'pending' });
    expect(threadReply(toThreads([missing])[0])).toBeNull();
    expect(threadReply(toThreads([pending])[0])).toBeNull();
  });

  it('shows the saved partial email receipt by parent', () => {
    const message = row('thread', {
      from: 'otto-device', to: 'both', body: 'Hello', deliveryStatus: 'partial',
      recipientStatuses: { dad: 'accepted', mom: 'failed' },
    });
    const html = renderToStaticMarkup(<MessageRow m={message} />);
    expect(html).toContain('Email accepted for some recipients');
    expect(html).toContain('Dad: accepted');
    expect(html).toContain('Mom: failed');
  });
});
