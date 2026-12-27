import { ParsedEmail, fetchEmailByMessageId } from './reader';
import {
  claimOperation,
  getExistingTaskForThread,
  getThreadContextState,
  getActiveDraftsForTask,
  saveTrainingCorpusEntry,
  upsertThreadContextState,
} from '../firestore/db';
import { getReconciliationAnalysis } from '../reconciliation/analyzer';
import { executeReconciliation } from '../reconciliation/executor';
import { captureHilSignal } from '../hil/training';
import { classifyReply, sentToClient } from './draft-outcome';
import type { EmailDraftDoc } from '../firestore/db';
import { writeQualityFailure } from '../quality/schema';
import { db, admin } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';
import { settings, op } from '../profile/settings';

export async function routeSentEmail(email: ParsedEmail): Promise<void> {
  try {
    const claimed = await claimOperation('sent', email.messageId);
    if (!claimed) {
      logger.info('SENT: already claimed — skipping duplicate', { messageId: email.messageId });
      return;
    }
    const existingTask = await getExistingTaskForThread(email.threadId);

    if (!existingTask?.taskId) {
      const TRAINING_EXCLUDED_ADDRESSES = new Set(settings.mail.trainingExcludedAddresses);
      const toList = email.toEmails ?? [];
      const isExcluded = toList.some(addr => TRAINING_EXCLUDED_ADDRESSES.has(addr.toLowerCase()));

      if (isExcluded) {
        logger.info('SENT: untracked thread to excluded address — skipping training corpus', {
          messageId: email.messageId,
          toEmails:  toList,
        });
        return;
      }

      logger.info('SENT: untracked thread — saving to training corpus', {
        messageId: email.messageId,
        threadId:  email.threadId,
        subject:   email.subject,
      });

      await saveTrainingCorpusEntry({
        messageId: email.messageId,
        threadId:  email.threadId,
        subject:   email.subject,
        to:        toList.join(', '),
        body:      email.body ?? '',
        sentAt:    admin.firestore.Timestamp.now(),
      }).catch((err: any) =>
        logger.warn('Failed to save training corpus entry', { err: err?.message })
      );
      return;
    }

    logger.info('SENT: tracked thread — running reconciliation', {
      messageId:  email.messageId,
      threadId:   email.threadId,
      taskId:     existingTask.taskId,
    });

    let threadState = await getThreadContextState(email.threadId);

    if (!threadState) {
      threadState = {
        threadId:           email.threadId,
        latestTaskId:       existingTask.taskId,
        latestTaskStatus:   'open',
        latestTaskTitle:    existingTask.taskTitle,
        latestTaskUrl:      existingTask.taskUrl,
        pendingConditions:  null,
        lastReconciliation: null,
        lastUpdatedAt:      admin.firestore.Timestamp.now(),
      };
      await upsertThreadContextState(email.threadId, threadState);
    }

    const drafts      = await getActiveDraftsForTask(existingTask.taskId);
    const pendingDraft = closestDraft(drafts, email.body ?? '');

    if (pendingDraft?.body && email.body) {
      const similarity = computeWordOverlap(pendingDraft.body, email.body);
      if (similarity >= RUPERT_SIMILARITY_THRESHOLD) {
        logger.info('SENT: Rupert-generated email — skipping reconciliation', {
          messageId:  email.messageId,
          threadId:   email.threadId,
          taskId:     existingTask.taskId,
          similarity: similarity.toFixed(2),
        });
        captureIfPair(pendingDraft, email);
        return;
      }
      logger.info(`SENT: ${op.name}-edited Rupert draft — proceeding with reconciliation`, {
        messageId:  email.messageId,
        threadId:   email.threadId,
        taskId:     existingTask.taskId,
        similarity: similarity.toFixed(2),
      });
    }

    const threadHistory = await fetchThreadHistory(email.threadId, 10);

    const result = await getReconciliationAnalysis(
      email,
      threadState,
      existingTask,
      pendingDraft,
      threadHistory,
      'production',
    );

    await executeReconciliation(result, existingTask, email);

    logger.info('SENT: reconciliation complete', {
      messageId:  email.messageId,
      threadId:   email.threadId,
      effect:     result.effect,
      confidence: result.confidence,
    });

    if (result.effect === `task-completed-by-${op.slug}`) {
      _checkClickupFp(email, existingTask.taskId).catch(err =>
        logger.warn('quality/clickup-fp: check failed', {
          messageId: email.messageId, err: err?.message,
        })
      );
    }

    if (pendingDraft?.body) captureIfPair(pendingDraft, email);

  } catch (err: any) {
    logger.error('routeSentEmail failed', {
      messageId: email.messageId,
      threadId:  email.threadId,
      err:       err?.message,
    });
  }
}

type ActiveDraft = EmailDraftDoc & { id: string };

export function closestDraft(drafts: ActiveDraft[], sentBody: string): ActiveDraft | null {
  const withBody = drafts.filter(draft => draft.body);
  if (!withBody.length || !sentBody) return drafts[0] ?? null;
  return withBody
    .map(draft => ({ draft, editRatio: classifyReply(draft.body!, sentBody).editRatio }))
    .sort((a, b) => a.editRatio - b.editRatio)[0].draft;
}

export function isTrainingPair(draft: Pick<EmailDraftDoc, 'toEmail' | 'body'>, email: Pick<ParsedEmail, 'toEmails' | 'ccEmails' | 'body'>): boolean {
  if (!draft.body || !email.body) return false;
  if (!sentToClient(draft.toEmail, email.toEmails ?? [], email.ccEmails ?? [])) return false;
  return classifyReply(draft.body, email.body).kind !== 'own-reply';
}

function captureIfPair(draft: ActiveDraft, email: ParsedEmail): void {
  if (!isTrainingPair(draft, email)) {
    logger.info('hil: sent email is not this draft — no training pair', { messageId: email.messageId, draftDocId: draft.id });
    return;
  }
  captureHilSignal(draft, email).catch(err =>
    logger.warn('hil: captureHilSignal failed', { messageId: email.messageId, err: err?.message }));
}

const FP_TASK_AGE_HOURS = 24;

async function _checkClickupFp(email: ParsedEmail, taskId: string): Promise<void> {
  const cutoff = admin.firestore.Timestamp.fromMillis(
    Date.now() - FP_TASK_AGE_HOURS * 60 * 60 * 1000
  );

  const classSnap = await db.collection('classifications')
    .where('threadId', '==', email.threadId)
    .where('confidence', '==', 'low')
    .where('dryRun',     '==', false)
    .limit(10)
    .get();

  if (classSnap.empty) return;

  const recentLowConf = classSnap.docs
    .map(d => ({ id: d.id, ...d.data() } as any))
    .find((r: any) => r.timestamp?.toMillis() >= cutoff.toMillis());

  if (!recentLowConf) return;

  const existing = await db.collection('qualityFailures')
    .where('type',     '==', 'clickup-fp')
    .where('threadId', '==', email.threadId)
    .limit(1)
    .get();

  if (!existing.empty) return;

  await writeQualityFailure({
    type:             'clickup-fp',
    severity:         'low',
    threadId:         email.threadId,
    messageId:        email.messageId,
    taskId,
    subject:          email.subject,
    brandId:          email.sender?.brand,
    evidence:         `task-completed-by-${op.slug} reconciliation on a low-confidence ` +
                      `classification created within ${FP_TASK_AGE_HOURS}h. ` +
                      `Classifier confidence='low', subject="${email.subject}"`,
    classificationId: recentLowConf.id,
  });

  logger.info('quality/clickup-fp: false-positive failure written', {
    threadId:         email.threadId,
    taskId,
    classificationId: recentLowConf.id,
  });
}

const RUPERT_SIMILARITY_THRESHOLD = 0.70;

function computeWordOverlap(draftBody: string, sentBody: string): number {
  const tokenise = (s: string): string[] =>
    s.toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 3);

  const draftWords = tokenise(draftBody);
  if (draftWords.length === 0) return 0;

  const sentSet    = new Set(tokenise(sentBody));
  const matchCount = draftWords.filter(w => sentSet.has(w)).length;
  return matchCount / draftWords.length;
}

async function fetchThreadHistory(threadId: string, maxMessages: number): Promise<ParsedEmail[]> {
  try {
    const { getGmailApi } = await import('./auth');
    const { GMAIL_USER }  = await import('../config');
    const gmail = getGmailApi();

    const thread = await gmail.users.threads.get({
      userId: GMAIL_USER,
      id:     threadId,
      format: 'metadata',
    });

    const messages = thread.data.messages ?? [];
    const recent   = messages.slice(-maxMessages).reverse();

    const parsed: ParsedEmail[] = [];
    for (const msg of recent) {
      if (!msg.id) continue;
      try {
        const email = await fetchEmailByMessageId(msg.id, false);
        if (email) parsed.push(email);
      } catch (err: any) {
        logger.warn('Failed to fetch thread history message', { messageId: msg.id, err: err?.message });
      }
    }
    return parsed;
  } catch (err: any) {
    logger.warn('Failed to fetch thread history', { threadId, err: err?.message });
    return [];
  }
}
