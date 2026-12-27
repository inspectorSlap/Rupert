import { createHash } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { admin, db } from '../firestore/admin';
import { enqueueReceiptDraft, type ReceiptDraftInput } from '../firestore/completion-draft-claims';
import { sendSystemAlert } from '../gchat/notify';

export async function queueReceiptDraftOrAlert(input: ReceiptDraftInput): Promise<void> {
  const { messageId, taskId } = input;
  try {
    await enqueueReceiptDraft(input);
  } catch {
    const subject = 'Receipt reply queue needs review';
    const reasoning = `The ClickUp task ${taskId} was already processed. Rupert could not confirm a receipt reply was queued for Gmail message ${messageId}. Check the thread and draft queue before preparing a reply.`;
    const id = 'receipt-queue-' + createHash('sha256').update(messageId).digest('hex');
    logger.error('Receipt draft queue write failed', { messageId, taskId });
    try {
      await db.collection('alerts').doc(id).create({
        type: 'receipt_queue_failure', subject, reasoning, messageId, taskId, from: 'Rupert receipt queue',
        brand: 'internal', resolved: false, dryRun: false, timestamp: admin.firestore.Timestamp.now(),
      });
    } catch (err) {
      if ((err as { code?: number } | null)?.code === 6) return;
      logger.error('Receipt queue review alert could not be saved', { messageId, taskId });
      await sendSystemAlert(subject, reasoning, 'warning').catch(() => {
        logger.error('Receipt queue review alert could not be escalated', { messageId, taskId });
      });
    }
  }
}
