import { beforeEach, expect, it, vi } from 'vitest';
import { queueReceiptDraftOrAlert } from '../src/gmail/receipt-draft-queue';
import { enqueueReceiptDraft } from '../src/firestore/completion-draft-claims';
import { sendSystemAlert } from '../src/gchat/notify';

const store = vi.hoisted(() => ({ collection: vi.fn(), doc: vi.fn(), create: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({
  db: store, admin: { firestore: { Timestamp: { now: () => 123 } } },
}));
vi.mock('../src/firestore/completion-draft-claims', () => ({ enqueueReceiptDraft: vi.fn() }));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ error: vi.fn() }));

const receipt = { messageId: 'gmail-message-1', taskId: 'task-1', taskName: 'Existing task', taskUrl: 'https://example.test/task-1' };
beforeEach(() => {
  vi.resetAllMocks();
  store.collection.mockReturnValue({ doc: store.doc });
  store.doc.mockReturnValue({ create: store.create });
  vi.mocked(sendSystemAlert).mockResolvedValue(undefined);
});

it.each([true, false])('does not alert for a new or already queued receipt (%s)', async enqueued => {
  vi.mocked(enqueueReceiptDraft).mockResolvedValue(enqueued);
  await queueReceiptDraftOrAlert(receipt);
  expect(enqueueReceiptDraft).toHaveBeenCalledExactlyOnceWith(receipt);
  expect(store.collection).not.toHaveBeenCalled();
  expect(sendSystemAlert).not.toHaveBeenCalled();
});

it('writes a stable dashboard alert with the existing task and message after queue failure', async () => {
  vi.mocked(enqueueReceiptDraft).mockRejectedValue(new Error('private provider message'));
  store.create.mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 6 });
  await queueReceiptDraftOrAlert(receipt);
  await queueReceiptDraftOrAlert(receipt);
  expect(store.doc.mock.calls[0]).toEqual(store.doc.mock.calls[1]);
  expect(store.create).toHaveBeenCalledWith(expect.objectContaining({
    type: 'receipt_queue_failure', taskId: 'task-1', messageId: 'gmail-message-1', resolved: false, dryRun: false,
    reasoning: expect.stringContaining('was already processed'),
  }));
  expect(JSON.stringify(store.create.mock.calls)).not.toContain('private provider message');
  expect(sendSystemAlert).not.toHaveBeenCalled();
});

it('falls back to the operator escalation and leaves successful ingress independent', async () => {
  vi.mocked(enqueueReceiptDraft).mockRejectedValue(new Error('queue unavailable'));
  store.create.mockRejectedValue(new Error('dashboard alert unavailable'));
  vi.mocked(sendSystemAlert).mockRejectedValueOnce(new Error('fallback unavailable'));
  await expect(queueReceiptDraftOrAlert(receipt)).resolves.toBeUndefined();
  expect(sendSystemAlert).toHaveBeenCalledExactlyOnceWith(
    'Receipt reply queue needs review', expect.stringMatching(/task-1.*gmail-message-1/), 'warning',
  );
});
