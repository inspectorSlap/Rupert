import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({
  get db() { return fs.current.db; },
  get admin() { return fs.current.admin; },
}));
vi.mock('../src/firestore/config', () => ({ getConfig: async () => ({ draftTriggerStatuses: ['complete', 'in review'] }) }));
vi.mock('../src/gmail/reader', () => ({ fetchEmailByMessageId: vi.fn() }));
vi.mock('../src/gmail/drafts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/gmail/drafts')>(),
  createEmailDraft: vi.fn(),
}));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: vi.fn(async () => {}), notifyDraftCreated: vi.fn(async () => {}) }));
vi.mock('../src/skills/pangram-check', () => ({ scoreDraftAsync: vi.fn(async () => {}) }));
vi.mock('../src/personas/extractor', () => ({ extractPersona: vi.fn(async () => {}) }));

import { fakeFirestore } from './helpers/fake-firestore';
import { handleClickUpWebhook, handleDraftTrigger, runCompletionDraftSweep, type ClickUpTaskState } from '../src/clickup/webhook';
import { runCatchUp } from '../src/clickup/catchup';
import { fetchEmailByMessageId } from '../src/gmail/reader';
import { createEmailDraft, GmailDraftRejected, type DraftResult } from '../src/gmail/drafts';
import { notifyDraftCreated, sendSystemAlert } from '../src/gchat/notify';
import { beginCompletionDelivery, claimCompletionDraft, enqueueReceiptDraft } from '../src/firestore/completion-draft-claims';

const EMAIL = { messageId: 'm-1', threadId: 't-1', subject: 'Subject', from: 'A', fromEmail: 'a@example.com', body: 'Body', sender: { brand: 'b1' } };
const DRAFT: DraftResult = { delivery: 'draft', autoSent: false, draftId: 'd-1', draftUrl: 'https://draft',
  toEmail: EMAIL.fromEmail, subject: 'Re: Subject', body: 'Hello' };
const STATE = { taskId: 'task-1', taskName: 'Task', messageId: 'm-1', status: 'in review' } as ClickUpTaskState;
const GENERATION_FAILED = new Error('Draft generation failed');
const CLAIMS = 'operationClaims';
const CLAIM_ID = 'draft__task-1_in_review';

beforeEach(() => {
  vi.resetAllMocks();
  fs.current = fakeFirestore();
  process.env['CLICKUP_API_TOKEN'] = 'test-only';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ comments: [] }), { status: 200 })));
  vi.mocked(fetchEmailByMessageId).mockResolvedValue(EMAIL as any);
  vi.mocked(createEmailDraft).mockImplementation(async input => {
    await input.beforeDelivery?.();
    return DRAFT;
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env['CLICKUP_API_TOKEN']; });

describe('a draft that fails during generation', () => {
  beforeEach(() => { vi.mocked(createEmailDraft).mockRejectedValueOnce(GENERATION_FAILED); });

  it('gives the claim back, so the task can be retried', async () => {
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();
  });

  it('tells Robin which task, at warning, with no client text', async () => {
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);
    expect(sendSystemAlert).toHaveBeenCalledTimes(1);
    const [title, body, severity] = vi.mocked(sendSystemAlert).mock.calls[0];
    expect(title).toBe('Draft not created');
    expect(body).toContain('task-1');
    expect(body).toContain('in review');
    expect(body).not.toContain('Subject');
    expect(severity).toBe('warning');
  });

  it('reports a retryable failure without consuming catch-up capacity', async () => {
    await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('retryable-failure');
  });

  it('records no draft and announces none', async () => {
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);
    expect(fs.current.ids('emailDrafts')).toEqual([]);
    expect(notifyDraftCreated).not.toHaveBeenCalled();
  });

  it('still reports failure if Firestore could not return the claim', async () => {
    vi.mocked(createEmailDraft).mockReset().mockImplementationOnce(async () => {
      fs.current.fail.transactionCommit = new Error('Firestore unavailable');
      throw GENERATION_FAILED;
    });
    await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('retryable-failure');
    expect(sendSystemAlert).toHaveBeenCalledTimes(1);
    expect(fs.current.doc(CLAIMS, CLAIM_ID).state).toBe('preparing');
  });

  it('gives the claim back even if the alert then fails', async () => {
    vi.mocked(sendSystemAlert).mockRejectedValueOnce(new Error('life down'));
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();
  });
});

describe('the retry', () => {
  it('claims and drafts on the next trigger, once', async () => {
    vi.mocked(createEmailDraft).mockRejectedValueOnce(GENERATION_FAILED);
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);

    await handleDraftTrigger('task-1', STATE, 'in review');
    expect(createEmailDraft).toHaveBeenCalledTimes(2);
    expect(notifyDraftCreated).toHaveBeenCalledTimes(1);
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeDefined();

    await handleDraftTrigger('task-1', STATE, 'in review');
    expect(createEmailDraft).toHaveBeenCalledTimes(2);
  });

  it('is what the catch-up pass does with the task', async () => {
    fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
    const task = { id: 'task-1', name: 'Task', status: { status: 'in review' }, list: { id: 'l' }, date_closed: String(Date.now()) };
    const opts = { recencyDays: 7, cap: 5, dryRun: false };

    vi.mocked(createEmailDraft).mockRejectedValueOnce(GENERATION_FAILED);
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);

    const [outcome] = await runCatchUp([task], opts);
    expect(outcome.fired).toBe(true);
    expect(createEmailDraft).toHaveBeenCalledTimes(2);
    expect(notifyDraftCreated).toHaveBeenCalledTimes(1);
  });

  it('a task that got its draft is left alone by the catch-up pass', async () => {
    fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
    const task = { id: 'task-1', name: 'Task', status: { status: 'in review' }, list: { id: 'l' }, date_closed: String(Date.now()) };
    await handleDraftTrigger('task-1', STATE, 'in review');
    const [outcome] = await runCatchUp([task], { recencyDays: 7, cap: 5, dryRun: false });
    expect(outcome).toMatchObject({ fired: false, reason: 'draft-exists' });
    expect(createEmailDraft).toHaveBeenCalledTimes(1);
  });

  it('a catch-up pass that fails too leaves the task for the next pass', async () => {
    fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
    const task = { id: 'task-1', name: 'Task', status: { status: 'in review' }, list: { id: 'l' }, date_closed: String(Date.now()) };
    vi.mocked(createEmailDraft).mockRejectedValueOnce(GENERATION_FAILED).mockRejectedValueOnce(GENERATION_FAILED);
    await handleDraftTrigger('task-1', STATE, 'in review').catch(() => undefined);

    const [failed] = await runCatchUp([task], { recencyDays: 7, cap: 5, dryRun: false });
    expect(failed.fired).toBe(false);
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();

    const [ok] = await runCatchUp([task], { recencyDays: 7, cap: 5, dryRun: false });
    expect(ok.fired).toBe(true);
  });
});

describe('a draft that works', () => {
  it('keeps its claim, records the draft and announces it', async () => {
    await handleDraftTrigger('task-1', STATE, 'in review');
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ namespace: 'draft', key: 'task-1_in_review' });
    expect(fs.current.ids('emailDrafts')).toHaveLength(1);
    expect(notifyDraftCreated).toHaveBeenCalledTimes(1);
    expect(sendSystemAlert).not.toHaveBeenCalled();
  });

  it('a duplicate webhook is skipped', async () => {
    await handleDraftTrigger('task-1', STATE, 'in review');
    await handleDraftTrigger('task-1', STATE, 'in review');
    expect(createEmailDraft).toHaveBeenCalledTimes(1);
  });

  it('hands the drafter the status the judge will score against', async () => {
    await handleDraftTrigger('task-1', STATE, 'in review');
    expect(createEmailDraft).toHaveBeenCalledWith(expect.objectContaining({ ticketStatusAtCallTime: 'in review' }));
  });
});

it.each(['throws', 'returns no email'])('retries when the linked Gmail fetch %s', async failure => {
  if (failure === 'throws') vi.mocked(fetchEmailByMessageId).mockRejectedValueOnce(new Error('gmail 503'));
  else vi.mocked(fetchEmailByMessageId).mockResolvedValueOnce(null);
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe(
    failure === 'throws' ? 'retryable-failure' : 'email-unavailable',
  );
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('draft-created');
});

it('leaves no claim when the task has no linked message yet', async () => {
  await expect(handleDraftTrigger('task-1', { ...STATE, messageId: null }, 'in review')).resolves.toBe('no-linked-email');
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();
});

it('retries when task comments fail before generation', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('retryable-failure');
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();
  expect(createEmailDraft).not.toHaveBeenCalled();
});

it('releases a definite provider rejection and retries once', async () => {
  vi.mocked(createEmailDraft).mockImplementationOnce(async input => {
    await input.beforeDelivery?.();
    throw new GmailDraftRejected();
  });
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('retryable-failure');
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toBeUndefined();
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('draft-created');
});

it('surfaces a lost Gmail write acknowledgement without replaying it', async () => {
  vi.mocked(createEmailDraft).mockImplementationOnce(async input => {
    await input.beforeDelivery?.();
    throw new Error('Connection lost');
  });
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('uncertain');
  expect(fs.current.doc(CLAIMS, CLAIM_ID).state).toBe('uncertain');
  expect(fs.current.ids('emailDrafts')).toHaveLength(1);
  expect(fs.current.doc('emailDrafts', fs.current.ids('emailDrafts')[0])).toMatchObject({
    taskId: 'task-1', delivery: 'uncertain', draftUrl: '',
  });
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('uncertain');
  expect(createEmailDraft).toHaveBeenCalledTimes(1);
  expect(sendSystemAlert).toHaveBeenCalledTimes(1);
});

it('does not use the catch-up creation cap for a held claim or let a receipt suppress a completion', async () => {
  const closed = String(Date.now());
  fs.current.seed(CLAIMS, CLAIM_ID, { state: 'preparing', leaseUntil: Date.now() + 60_000 });
  fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
  fs.current.seed('classifications', 'c-2', { taskId: 'task-2', messageId: 'm-2' });
  fs.current.seed('emailDrafts', 'old-receipt', { taskId: 'https://app.clickup.com/t/task-2', triggerStatus: 'receipt_ack' });
  const status = { status: 'in review' };
  await expect(runCatchUp([
    { id: 'task-1', name: 'Task One', status, date_closed: closed },
    { id: 'task-2', name: 'Task Two', status, date_closed: closed },
  ], { recencyDays: 7, cap: 1, dryRun: false })).resolves.toEqual([
    { taskId: 'task-1', taskName: 'Task One', fired: false, reason: 'already-claimed' },
    { taskId: 'task-2', taskName: 'Task Two', fired: true, reason: 'draft-created' },
  ]);
  expect(createEmailDraft).toHaveBeenCalledTimes(1);
});

it('acknowledges a status webhook after the durable completion job and mirror commit', async () => {
  fs.current.seed('clickupTasks', 'task-1', { status: 'open' });
  fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
    name: 'Task', status: { status: 'in review' }, list: { id: 'fixture-list' },
  })));
  await handleClickUpWebhook({ event: 'taskStatusUpdated', task_id: 'task-1' });
  expect(createEmailDraft).not.toHaveBeenCalled();
  expect(fs.current.doc('clickupTasks', 'task-1').status).toBe('in review');
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({
    state: 'pending', job: { triggerStatus: 'in review', taskId: 'task-1', messageId: 'm-1' },
  });

  vi.mocked(fetchEmailByMessageId).mockRejectedValueOnce(new Error('Temporary Gmail read failure'));
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  try {
    await runCompletionDraftSweep();
    expect(fs.current.doc(CLAIMS, CLAIM_ID).state).toBe('pending');
    await runCompletionDraftSweep();
    expect(fetchEmailByMessageId).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(fs.current.doc(CLAIMS, CLAIM_ID).nextLinkedCompletionRunAt);
    await Promise.all([runCompletionDraftSweep(), runCompletionDraftSweep()]);
    expect(createEmailDraft).toHaveBeenCalledTimes(1);
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ state: 'completed', delivery: 'draft' });
    expect(fs.current.doc(CLAIMS, CLAIM_ID).nextLinkedCompletionRunAt).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});

it('retains a webhook job until its missing classification link becomes available', async () => {
  fs.current.seed('clickupTasks', 'task-1', { status: 'open' });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ name: 'Task', status: { status: 'in review' } })));
  await handleClickUpWebhook({ event: 'taskStatusUpdated', task_id: 'task-1' });
  await runCompletionDraftSweep();
  expect(createEmailDraft).not.toHaveBeenCalled();
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ state: 'pending', job: { messageId: null } });
  fs.current.seed('classifications', 'class-1', { taskId: 'task-1', messageId: 'm-1' });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(fs.current.doc(CLAIMS, CLAIM_ID).nextCompletionRunAt);
  try {
    await runCompletionDraftSweep();
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ state: 'completed', job: { messageId: 'm-1' } });
    expect(createEmailDraft).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
});

it('never looks in Gmail for a ticket made from a transcript, and lets its draft go like any ticket without an email', async () => {
  const now = Date.now(), stuck = 'draft__task-2_in_review';
  // Queued before, when the stand-in was taken for an email and retried without end.
  fs.current.seed(CLAIMS, stuck, {
    state: 'pending', nextLinkedCompletionRunAt: now - 1,
    job: { taskId: 'task-2', taskName: 'Notes', messageId: 'transcript_task-2', triggerStatus: 'in review', isDirect: false },
  });
  for (const id of ['task-1', 'task-2']) fs.current.seed('classifications', `transcript_${id}`, { taskId: id, messageId: `transcript_${id}` });
  fs.current.seed('clickupTasks', 'task-1', { status: 'open' });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ name: 'Task', status: { status: 'in review' } })));
  await handleClickUpWebhook({ event: 'taskStatusUpdated', task_id: 'task-1' });
  const clock = vi.spyOn(Date, 'now');
  try {
    await runCompletionDraftSweep();
    for (const id of [CLAIM_ID, stuck]) {
      expect(fs.current.doc(CLAIMS, id)).toMatchObject({ state: 'pending', unlinkedSince: expect.any(Number) });
      expect(fs.current.doc(CLAIMS, id).nextLinkedCompletionRunAt).toBeUndefined();
    }
    // An email that joins the ticket later still gets its reply.
    fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
    clock.mockReturnValue(now + 6.1 * 60 * 60_000);
    await runCompletionDraftSweep();
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ state: 'completed', job: { messageId: 'm-1' } });
    expect(fs.current.doc(CLAIMS, stuck).state).toBe('unlinked-expired');
    expect(fetchEmailByMessageId).not.toHaveBeenCalledWith(expect.stringContaining('transcript_'));
    expect(createEmailDraft).toHaveBeenCalledOnce();
  } finally { clock.mockRestore(); }
});

it('shows an interrupted delivery in the dashboard without starting Gmail work again', async () => {
  fs.current.seed('clickupTasks', 'task-1', { status: 'open' });
  fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ name: 'Task', status: { status: 'in review' } })));
  await handleClickUpWebhook({ event: 'taskStatusUpdated', task_id: 'task-1' });
  const key = 'task-1_in_review';
  const owner = await claimCompletionDraft(key);
  if (owner.state !== 'owned') throw new Error('Expected preparation ownership');
  await beginCompletionDelivery(key, owner.owner, {
    messageId: 'm-1',
    operatorRecord: {
      taskId: 'task-1', taskName: 'Task', taskUrl: '', toEmail: EMAIL.fromEmail, toName: 'Client',
      subject: 'Subject', draftId: '', draftUrl: '', triggerStatus: 'in review', delivery: 'uncertain',
    },
  });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(fs.current.doc(CLAIMS, CLAIM_ID).nextLinkedCompletionRunAt);
  try {
    await runCompletionDraftSweep();
    expect(createEmailDraft).not.toHaveBeenCalled();
    expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ state: 'uncertain' });
    expect(fs.current.doc('emailDrafts', fs.current.ids('emailDrafts')[0])).toMatchObject({ delivery: 'uncertain' });
    expect(sendSystemAlert).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
});

it('expires old unlinked work without letting it use the linked completion budget', async () => {
  const now = Date.now();
  for (let i = 0; i < 10; i++) {
    const taskId = `unlinked-${i}`;
    fs.current.seed(CLAIMS, `draft__${taskId}_in_review`, {
      state: 'pending', unlinkedSince: now - 6 * 60 * 60_000, nextCompletionRunAt: now - 1,
      job: { taskId, taskName: 'Internal', messageId: null, triggerStatus: 'in review', isDirect: false },
    });
  }
  fs.current.seed('classifications', 'c-1', { taskId: 'task-1', messageId: 'm-1' });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ name: 'Task', status: { status: 'in review' } })));
  await handleClickUpWebhook({ event: 'taskStatusUpdated', task_id: 'task-1' });
  await runCompletionDraftSweep();
  expect(fs.current.doc(CLAIMS, CLAIM_ID).state).toBe('completed');
  expect(fs.current.doc(CLAIMS, 'draft__unlinked-0_in_review')).toMatchObject({ state: 'unlinked-expired' });
  expect(fs.current.doc(CLAIMS, 'draft__unlinked-0_in_review').nextCompletionRunAt).toBeUndefined();
  expect(createEmailDraft).toHaveBeenCalledOnce();
});

it('normalizes a mixed-case legacy completion claim without delivering again', async () => {
  fs.current.seed(CLAIMS, 'draft__task-1_In_ReVieW', { namespace: 'draft', key: 'task-1_In_ReVieW' });
  await expect(handleDraftTrigger('task-1', STATE, 'in review')).resolves.toBe('already-claimed');
  expect(fs.current.doc(CLAIMS, CLAIM_ID)).toMatchObject({ namespace: 'draft', key: 'task-1_in_review' });
  expect(createEmailDraft).not.toHaveBeenCalled();
});

it('acknowledges receipt enqueue before drafting and deduplicates redelivery per inbound message', async () => {
  const input = { messageId: 'm-1', taskId: 'task-1', taskName: 'Task', taskUrl: 'https://clickup.example.test/task-1' };
  const accepted = await Promise.all([enqueueReceiptDraft(input), enqueueReceiptDraft({ ...input, taskId: 'another-task' })]);
  expect(accepted.filter(Boolean)).toHaveLength(1);
  expect(createEmailDraft).not.toHaveBeenCalled();
  await Promise.all([runCompletionDraftSweep(), runCompletionDraftSweep()]);
  expect(createEmailDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    messageId: 'm-1', isReceiptAck: true, taskComments: [],
  }));
  expect(notifyDraftCreated).not.toHaveBeenCalled();
  expect(await enqueueReceiptDraft(input)).toBe(false);
  await runCompletionDraftSweep();
  expect(createEmailDraft).toHaveBeenCalledOnce();
});

it.each([
  ['no meeting', null, { meetingAlreadyScheduled: undefined, meetingHandledSeparately: false }],
  ['one on hold', { status: 'held' }, { meetingAlreadyScheduled: undefined, meetingHandledSeparately: true }],
  ['one still ahead', { status: 'booked', bookedStart: '2099-01-01T15:00:00Z' }, { meetingAlreadyScheduled: '2099-01-01T15:00:00Z', meetingHandledSeparately: false }],
  ['one already over', { status: 'booked', bookedStart: '2020-01-01T15:00:00Z' }, { meetingAlreadyScheduled: undefined, meetingHandledSeparately: true }],
])('tells the writer about the thread\'s meeting: %s', async (_name, meeting, told) => {
  if (meeting) fs.current.seed('pendingMeetings', 'p-1', { threadId: 't-1', createdAt: { toMillis: () => 1 }, ...meeting });
  await handleDraftTrigger('task-1', STATE, 'complete');
  expect(createEmailDraft).toHaveBeenCalledWith(expect.objectContaining(told));
});

it('knows whether the work in a thread already has its reply', async () => {
  const { ticketReplyInThread } = await import('../src/firestore/db');
  fs.current.seed('emailDrafts', 'offer', { threadId: 't-1', triggerStatus: 'meeting_offer' });
  expect(await ticketReplyInThread('t-1')).toBe(false);
  fs.current.seed('emailDrafts', 'work', { threadId: 't-1', triggerStatus: 'in progress' });
  expect(await ticketReplyInThread('t-1')).toBe(true);
  expect(await ticketReplyInThread('t-2')).toBe(false);
});
