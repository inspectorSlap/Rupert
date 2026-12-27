import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFirestore } from './helpers/fake-firestore';

const state = vi.hoisted(() => ({
  fs: null as ReturnType<typeof fakeFirestore> | null,
  getThread: vi.fn(),
  send: vi.fn(),
  list: vi.fn(),
  modify: vi.fn(),
  alert: vi.fn(),
}));
vi.mock('../src/firestore/admin', () => ({
  get db() { return state.fs!.db; },
  get admin() { return state.fs!.admin; },
}));
vi.mock('../src/gmail/auth', () => ({
  getGmailApi: () => ({
    users: {
      threads: { get: state.getThread },
      messages: { send: state.send, list: state.list, modify: state.modify },
    },
  }),
}));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: state.alert }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), error: vi.fn() }));

import { runScheduledEmailSweep } from '../src/gmail/scheduled-send';
import { beginAutoSend, claimAutoSend, finishAutoSend } from '../src/firestore/auto-send-queue';
import { saveDraftRecord } from '../src/firestore/db';
import { GMAIL_USER } from '../src/config';

const QUEUE = 'pendingAutoSend';
const ID = 'fixture-queue';
const START = 1_800_000_000_000;
const LEASE = 10 * 60_000;
let now: number;

function seed(overrides: Record<string, unknown> = {}) {
  const stamp = state.fs!.admin.firestore.Timestamp.fromMillis;
  state.fs!.seed(QUEUE, ID, {
    status: 'pending',
    scheduledAt: stamp(START),
    createdAt: stamp(START - 1_000),
    contextReadStartedAtMs: START - 5_000,
    contextMessageIds: ['known-prior'],
    raw: Buffer.from('X-Rupert-Author: auto-reply\r\n\r\nTest').toString('base64url'),
    messageId: 'original',
    threadId: 'thread',
    subject: 'Re: subject',
    body: 'Test',
    toEmail: 'fixture@example.test',
    brandId: 'fixture-brand',
    ...overrides,
  });
}

function read() { return state.fs!.doc(QUEUE, ID); }
function config(responseMode: string) { state.fs!.seed('settings', 'appConfig', { responseMode }); }
function providerError(status: number, retryAfter?: string) {
  return Object.assign(new Error(`Gmail ${status}`), {
    response: { status, headers: new Headers(retryAfter ? { 'Retry-After': retryAfter } : {}) },
  });
}
function threadReply(id: string, internalDate: number, own = false) {
  return { id, internalDate: String(internalDate), labelIds: own ? ['SENT'] : ['INBOX'], payload: { headers: [
    { name: 'From', value: own ? GMAIL_USER : 'fixture@example.test' },
    ...(own ? [{ name: 'X-Rupert-Author', value: 'auto-reply' }] : []),
  ] } };
}

beforeEach(() => {
  vi.resetAllMocks();
  now = START;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  state.fs = fakeFirestore();
  config('automated');
  seed();
  state.getThread.mockResolvedValue({ data: { messages: [threadReply('original', START - 6000)] } });
  state.send.mockResolvedValue({ data: { id: 'gmail-sent' } });
  state.list.mockResolvedValue({ data: {} });
  state.modify.mockResolvedValue({});
  state.alert.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('transactional Gmail delivery', () => {
  it('allows one Gmail call even when two sweeps read the same due row', async () => {
    await Promise.all([runScheduledEmailSweep(), runScheduledEmailSweep()]);
    expect(state.fs!.transactionConflicts).toBeGreaterThan(0);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0][1]).toEqual({ retry: false });
    expect(read()).toMatchObject({ status: 'sent', sentMessageId: 'gmail-sent', attemptCount: 1 });
    const mime = Buffer.from(state.send.mock.calls[0][0].requestBody.raw, 'base64url').toString();
    expect(mime).toContain(`Message-ID: <${read().attemptMessageId}>`);
    expect(mime).toContain(`X-Rupert-Delivery-Attempt: ${read().attemptMessageId}`);
    expect(read().attemptMessageId).toMatch(/@northstar\.example$/);
  });

  it('reclaims a crash before send but fences the previous owner', async () => {
    const first = (await claimAutoSend(ID))!;
    now += LEASE + 1;
    const second = (await claimAutoSend(ID))!;
    expect(second.owner).not.toBe(first.owner);
    expect(await beginAutoSend(first)).toBeNull();
    expect(await beginAutoSend(second)).toMatchObject({ attemptCount: 1 });
    expect(await finishAutoSend(first, 'sending', { status: 'sent' })).toBe(false);
    expect(read().status).toBe('sending');
  });

  it('retries an explicit rate-limit rejection after the provider retry time', async () => {
    state.send.mockRejectedValueOnce(providerError(429, '900'));
    await runScheduledEmailSweep();
    expect(read().status).toBe('pending');
    expect(read().scheduledAt.toMillis()).toBe(START + 900_000);
    const rejectedAttempt = read().attemptMessageId;
    now += 899_999;
    await runScheduledEmailSweep();
    expect(state.send).toHaveBeenCalledTimes(1);
    now++;
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'sent', attemptCount: 2 });
    expect(read().attemptMessageId).not.toBe(rejectedAttempt);
  });

  it('reconciles a Gmail success after the Firestore receipt commit fails', async () => {
    state.send.mockImplementationOnce(async () => {
      state.fs!.fail.transactionCommit = new Error('Firestore acknowledgement lost');
      return { data: { id: 'gmail-sent' } };
    });
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'sending', attemptCount: 1 });
    const attempt = read().attemptMessageId;
    now += LEASE + 1;
    state.list.mockResolvedValueOnce({ data: { messages: [{ id: 'gmail-sent' }] } });
    await runScheduledEmailSweep();
    expect(state.list).toHaveBeenCalledWith(expect.objectContaining({ q: `rfc822msgid:<${attempt}>` }));
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(read()).toMatchObject({ status: 'sent', sentMessageId: 'gmail-sent' });
    const recordId = await saveDraftRecord({
      taskId: 'task', taskName: 'Task', taskUrl: '', toEmail: 'fixture@example.test', toName: 'Fixture',
      subject: 'Re: subject', draftId: '', draftUrl: '', triggerStatus: 'complete',
      delivery: 'scheduled', autoSent: false, autoSendQueueId: ID,
    });
    expect(state.fs!.doc('emailDrafts', recordId)).toMatchObject({
      delivery: 'sent', autoSent: true, sentMessageId: 'gmail-sent', taskId: 'task',
    });
  });

  it.each([providerError(503), new Error('connection interrupted')])('surfaces an uncertain write (%o) without replay', async error => {
    state.send.mockRejectedValueOnce(error);
    await runScheduledEmailSweep();
    expect(read().status).toBe('sending');
    now += LEASE + 1;
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'uncertain', deliveryState: { delivery: 'uncertain', autoSent: false } });
    expect(state.fs!.doc('emailDrafts', `auto-send-${ID}`)).toMatchObject({ delivery: 'uncertain' });
    expect(state.alert).toHaveBeenCalledTimes(1);
    await runScheduledEmailSweep();
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('cannot assume an expired sending claim was never used', async () => {
    const item = (await claimAutoSend(ID))!;
    await beginAutoSend(item);
    now += LEASE + 1;
    await runScheduledEmailSweep();
    expect(read().status).toBe('uncertain');
    expect(state.send).not.toHaveBeenCalled();
  });

  it('holds queued work while mode is draft-only, including a change during thread lookup', async () => {
    state.getThread.mockImplementationOnce(async () => {
      config('draft-only');
      return { data: { messages: [] } };
    });
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'pending', deliveryState: { delivery: 'held' } });
    expect(state.send).not.toHaveBeenCalled();
    now = read().scheduledAt.toMillis();
    await runScheduledEmailSweep();
    expect(state.getThread).toHaveBeenCalledTimes(1);
    expect(state.send).not.toHaveBeenCalled();
    config('automated');
    now = read().scheduledAt.toMillis();
    await runScheduledEmailSweep();
    expect(read().status).toBe('sent');
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('holds legacy pending items that cannot be checked against their generation context', async () => {
    seed({ contextReadStartedAtMs: undefined, contextMessageIds: undefined });
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'held', raw: expect.any(String), deliveryState: { delivery: 'held' } });
    await runScheduledEmailSweep();
    expect(state.alert).toHaveBeenCalledExactlyOnceWith('Legacy automatic reply held', expect.stringContaining(ID), 'warning');
    expect(state.getThread).not.toHaveBeenCalled();
    expect(state.send).not.toHaveBeenCalled();
  });

  it('supersedes a human reply posted during generation, before enqueue', async () => {
    state.getThread.mockResolvedValueOnce({ data: { messages: [
      threadReply('known-prior', START - 8000),
      threadReply('original', START - 6000),
      threadReply('human', START - 3000),
    ] } });
    await runScheduledEmailSweep();
    expect(state.send).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ status: 'superseded', supersededBy: { messageId: 'human', author: 'sender' } });
  });

  it('does not supersede a known prior or a later Rupert-authored message', async () => {
    state.getThread.mockResolvedValueOnce({ data: { messages: [
      threadReply('known-prior', START - 8000),
      threadReply('original', START - 6000),
      threadReply('rupert', START - 100, true),
    ] } });
    await runScheduledEmailSweep();
    expect(read().status).toBe('sent');
  });

  it('retains a transient thread lookup failure as pre-send work for a later sweep', async () => {
    state.getThread.mockRejectedValueOnce(new Error('Thread read unavailable'));
    await runScheduledEmailSweep();
    expect(read().status).toBe('preparing');
    expect(state.send).not.toHaveBeenCalled();
    now += LEASE + 1;
    await runScheduledEmailSweep();
    expect(read().status).toBe('sent');
    expect(state.send).toHaveBeenCalledTimes(1);
  });
  it('parks a paused reply at its send-by deadline even when automation is re-enabled', async () => {
    seed({ sendBy: state.fs!.admin.firestore.Timestamp.fromMillis(START + 60_000) });
    config('draft-only');
    await runScheduledEmailSweep();
    now = START + 60_000;
    config('automated');
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'held', deliveryState: { deliveryError: expect.stringContaining('expired') } });
    expect(state.send).not.toHaveBeenCalled();
  });

  it('checks the original thread for an exact Sent attempt when Message-ID search misses', async () => {
    state.send.mockRejectedValueOnce(new Error('connection interrupted'));
    await runScheduledEmailSweep();
    now += LEASE + 1;
    state.getThread.mockResolvedValueOnce({ data: { messages: [
      { id: 'inbox-copy', labelIds: ['INBOX'], payload: { headers: [{ name: 'X-Rupert-Delivery-Attempt', value: read().attemptMessageId }] } },
      { id: 'sent-copy', labelIds: ['SENT'], payload: { headers: [{ name: 'X-Rupert-Delivery-Attempt', value: read().attemptMessageId }] } },
    ] } });
    await runScheduledEmailSweep();
    expect(read()).toMatchObject({ status: 'sent', sentMessageId: 'sent-copy' });
    expect(state.send).toHaveBeenCalledOnce();
  });

});
