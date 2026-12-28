import { ParsedEmail } from '../gmail/reader';
import { ExistingThreadTask, getActiveDraftsForTask, cancelDraftRecord, upsertThreadContextState, appendDigestAction, markTaskClosedByReply } from '../firestore/db';
import { closeTask, addCommentToTask, updateTaskDescription } from '../clickup/actions';
import { getGmailApi } from '../gmail/auth';
import { GMAIL_USER } from '../config';
import { ReconciliationResult } from './types';
import { AUTO_ACTION_CONFIDENCE_THRESHOLD } from './analyzer';
import * as logger from 'firebase-functions/logger';
import { op, zone } from '../profile/settings';
import { sayWhen } from '../platform/local-time';

export async function executeReconciliation(
  result:       ReconciliationResult,
  existingTask: ExistingThreadTask,
  email:        ParsedEmail,
): Promise<void> {
  const taskId = existingTask.taskId;

  if (result.confidence < AUTO_ACTION_CONFIDENCE_THRESHOLD) {
    logger.info(`Reconciliation below confidence threshold — holding for ${op.name} review`, {
      threadId:   email.threadId,
      effect:     result.effect,
      confidence: result.confidence,
      threshold:  AUTO_ACTION_CONFIDENCE_THRESHOLD,
    });
    await appendDigestAction({
      type:          'ticket-commented',
      correlationId: email.messageId,
      ticketId:      taskId,
      ticketLink:    existingTask.taskUrl ?? undefined,
      threadId:      email.threadId,
      threadSubject: email.subject,
      summary:       `⚠️ Low-confidence reconciliation (${(result.confidence * 100).toFixed(0)}%) — held for review: ${result.reasoning}`,
      reasoning:     result.reasoning,
      reversibleVia: 'No action taken — review manually',
    }).catch((err: any) => logger.warn('appendDigestAction failed', { err: err?.message }));
    return;
  }

  try {
    switch (result.ticketAction) {
      case 'close': {
        const comment = `[Rupert] ${op.name} handled this directly.\n\n${result.reasoning}`;
        await markTaskClosedByReply(taskId, email.messageId);
        try {
          await closeTask(taskId, comment);
        } catch (err: any) {
          await appendDigestAction({
            type:          'ticket-commented',
            correlationId: email.messageId,
            ticketId:      taskId,
            ticketLink:    existingTask.taskUrl ?? undefined,
            threadId:      email.threadId,
            threadSubject: email.subject,
            summary:       `⚠️ Ticket "${existingTask.taskTitle ?? taskId}" could not be closed. ${op.name} handled it directly, so close it in ClickUp`,
            reasoning:     `${result.reasoning}\n${err?.message ?? err}`,
          }).catch((digestErr: any) => logger.warn('appendDigestAction failed', { err: digestErr?.message }));
          throw err;
        }
        await upsertThreadContextState(email.threadId, { latestTaskStatus: 'closed' });
        await appendDigestAction({
          type:          'ticket-closed',
          correlationId: email.messageId,
          ticketId:      taskId,
          ticketLink:    existingTask.taskUrl ?? undefined,
          threadId:      email.threadId,
          threadSubject: email.subject,
          summary:       `Ticket "${existingTask.taskTitle ?? taskId}" closed — ${op.name} handled directly`,
          reasoning:     result.reasoning,
          reversibleVia: 'Reopen ticket in ClickUp',
        });
        logger.info('Reconciliation: ticket closed', { taskId });
        break;
      }

      case 'comment': {
        const commentText = buildReconciliationComment(result, email);
        await addCommentToTask(taskId, commentText);
        await appendDigestAction({
          type:          'ticket-commented',
          correlationId: email.messageId,
          ticketId:      taskId,
          ticketLink:    existingTask.taskUrl ?? undefined,
          threadId:      email.threadId,
          threadSubject: email.subject,
          summary:       `Comment added to "${existingTask.taskTitle ?? taskId}": ${result.reasoning.slice(0, 80)}`,
          reasoning:     result.reasoning,
        });
        logger.info('Reconciliation: comment added', { taskId });
        break;
      }

      case 'update-description': {
        const newDescription = buildUpdatedDescription(result, email, existingTask);
        await updateTaskDescription(taskId, newDescription);
        await appendDigestAction({
          type:          'ticket-description-updated',
          correlationId: email.messageId,
          ticketId:      taskId,
          ticketLink:    existingTask.taskUrl ?? undefined,
          threadId:      email.threadId,
          threadSubject: email.subject,
          summary:       `Ticket "${existingTask.taskTitle ?? taskId}" description updated — scope changed by ${op.name}`,
          reasoning:     result.reasoning,
        });
        logger.info('Reconciliation: description updated', { taskId });
        break;
      }

      case 'no-action':
        logger.info('Reconciliation: no ticket action', { taskId, effect: result.effect });
        break;
    }
  } catch (err: any) {
    logger.error('Reconciliation ticket action failed', { taskId, action: result.ticketAction, err: err?.message });
  }

  try {
    if (result.pendingDraftAction === 'cancel' || result.pendingDraftAction === 'regenerate') {
      const active = await getActiveDraftsForTask(taskId);
      const drafts = active.filter(draft => draft.draftId && draft.draftUrl);

      for (const draft of drafts) {
        try {
          const gmail = getGmailApi();
          await gmail.users.drafts.delete({ userId: GMAIL_USER, id: draft.draftId });
          logger.info('Gmail draft deleted', { draftId: draft.draftId, taskId });
        } catch (gmailErr: any) {
          logger.warn('Failed to delete Gmail draft (may already be gone)', {
            draftId: draft.draftId,
            err:     gmailErr?.message,
          });
        }

        await cancelDraftRecord(draft.id, `reconciliation: ${result.effect}`);

        await appendDigestAction({
          type:          result.pendingDraftAction === 'regenerate' ? 'draft-regenerated' : 'draft-cancelled',
          correlationId: email.messageId,
          ticketId:      taskId,
          ticketLink:    existingTask.taskUrl ?? undefined,
          threadId:      email.threadId,
          threadSubject: email.subject,
          summary:       result.pendingDraftAction === 'regenerate'
            ? `Draft regeneration queued — scope changed, old draft cancelled`
            : `Pending draft cancelled — ${op.name} already replied`,
          reasoning:     `Draft to ${draft.toEmail} ${result.pendingDraftAction === 'regenerate' ? 'cancelled for regeneration' : 'cancelled'}: ${result.reasoning}`,
        });
      }

      if (drafts.length > 0) {
        logger.info(`Reconciliation: ${drafts.length} draft(s) cancelled`, { taskId });
      }
    }
  } catch (err: any) {
    logger.error('Reconciliation draft action failed', { taskId, err: err?.message });
  }

  if (result.pendingConditions?.length) {
    try {
      await upsertThreadContextState(email.threadId, {
        pendingConditions:  result.pendingConditions,
        lastReconciliation: result,
      });
      logger.info('Reconciliation: pending conditions saved', {
        threadId:   email.threadId,
        conditions: result.pendingConditions.length,
      });
    } catch (err: any) {
      logger.error('Failed to save pending conditions', { threadId: email.threadId, err: err?.message });
    }
  } else {
    await upsertThreadContextState(email.threadId, {
      lastReconciliation: result,
    }).catch((err: any) => logger.warn('upsertThreadContextState failed', { err: err?.message }));
  }
}

function buildReconciliationComment(result: ReconciliationResult, email: ParsedEmail): string {
  const header = `[Rupert — ${formatEffect(result.effect)}]`;
  const body   = result.contextNote ?? result.reasoning;
  return `${header}\n\n${body}`;
}

function buildUpdatedDescription(
  result:       ReconciliationResult,
  email:        ParsedEmail,
  existingTask: ExistingThreadTask,
): string {
  return [
    `[Scope updated by ${op.name} on ${sayWhen(email.date, zone, 'full', email.date)}]`,
    '',
    result.contextNote ?? result.reasoning,
  ].join('\n');
}

function formatEffect(effect: string): string {
  return effect
    .split('-')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
