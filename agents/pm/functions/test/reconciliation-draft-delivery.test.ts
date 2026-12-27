import { expect, it, vi } from 'vitest';
import type { ExistingThreadTask } from '../src/firestore/db';
import type { ParsedEmail } from '../src/gmail/reader';

const mocks = vi.hoisted(() => ({ getDrafts: vi.fn(), cancel: vi.fn(), deleteDraft: vi.fn(), order: [] as string[] }));
vi.mock('../src/firestore/db', () => ({
  getActiveDraftsForTask: mocks.getDrafts,
  cancelDraftRecord: mocks.cancel,
  upsertThreadContextState: vi.fn(async () => undefined),
  appendDigestAction: vi.fn(async () => undefined),
  markTaskClosedByReply: vi.fn(async (taskId: string, messageId: string) => { mocks.order.push(`mark ${taskId} ${messageId}`); }),
}));
vi.mock('../src/clickup/actions', () => ({ closeTask: vi.fn(async () => { mocks.order.push('close'); }), addCommentToTask: vi.fn(), updateTaskDescription: vi.fn() }));
vi.mock('../src/gmail/auth', () => ({ getGmailApi: () => ({ users: { drafts: { delete: mocks.deleteDraft } } }) }));
vi.mock('../src/reconciliation/analyzer', () => ({ AUTO_ACTION_CONFIDENCE_THRESHOLD: 0.75 }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

import { executeReconciliation } from '../src/reconciliation/executor';
import { closeTask } from '../src/clickup/actions';
import { appendDigestAction, upsertThreadContextState } from '../src/firestore/db';

it('only deletes Gmail drafts, leaving delivery records to the automatic queue', async () => {
  mocks.getDrafts.mockResolvedValue([
    { id: 'draft', draftId: 'gmail-draft', draftUrl: 'https://mail.google.com/mail/#drafts/thread' },
    { id: 'queued', draftId: '', draftUrl: '', delivery: 'scheduled' },
    { id: 'legacy', draftId: 'legacy-queue-id', draftUrl: '', autoSent: true },
    { id: 'review', draftId: '', draftUrl: '', delivery: 'uncertain' },
  ]);
  await executeReconciliation({
    effect: 'task-completed-by-robin',
    ticketAction: 'no-action',
    pendingDraftAction: 'cancel',
    reasoning: 'Handled by hand',
    confidence: 1,
  }, { taskId: 'fixture' } as ExistingThreadTask, { threadId: 'thread', messageId: 'human-reply' } as ParsedEmail);
  expect(mocks.deleteDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'gmail-draft' }));
  expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('draft', 'reconciliation: task-completed-by-robin');
});

it('marks a ticket closed by Robin\'s reply before closing it, so the status change drafts no second "done" email', async () => {
  mocks.getDrafts.mockResolvedValue([]);
  await executeReconciliation({
    effect: 'task-completed-by-robin', ticketAction: 'close', pendingDraftAction: 'cancel', reasoning: 'Work is done', confidence: 0.95,
  }, { taskId: 'fixture' } as ExistingThreadTask, { threadId: 'thread', messageId: 'human-reply' } as ParsedEmail);
  expect(mocks.order).toEqual(['mark fixture human-reply', 'close']);
});

it('says so when ClickUp would not close the ticket, and never records it as closed', async () => {
  vi.mocked(appendDigestAction).mockClear();
  vi.mocked(upsertThreadContextState).mockClear();
  mocks.cancel.mockClear();
  mocks.getDrafts.mockResolvedValue([{ id: 'draft', draftId: 'gmail-draft', draftUrl: 'https://mail.google.com/mail/#drafts/thread' }]);
  vi.mocked(closeTask).mockRejectedValueOnce(new Error('ClickUp did not close the ticket (400, status "Closed"): Status not found'));
  await executeReconciliation({
    effect: 'task-completed-by-robin', ticketAction: 'close', pendingDraftAction: 'cancel', reasoning: 'Work is done', confidence: 0.95,
  }, { taskId: 'fixture', taskTitle: 'Footer link' } as ExistingThreadTask, { threadId: 'thread', messageId: 'human-reply' } as ParsedEmail);
  const recorded = vi.mocked(appendDigestAction).mock.calls.map(([action]) => action);
  expect(recorded.map(action => action.type)).not.toContain('ticket-closed');
  expect(recorded[0].summary).toContain('could not be closed');
  expect(recorded[0].reasoning).toContain('Status not found');
  expect(vi.mocked(upsertThreadContextState).mock.calls.some(([, state]) => 'latestTaskStatus' in state)).toBe(false);
  expect(mocks.cancel).toHaveBeenCalledOnce();
});
