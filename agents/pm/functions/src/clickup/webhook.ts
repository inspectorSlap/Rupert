import { createHmac, timingSafeEqual } from 'crypto';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { fetchEmailByMessageId } from '../gmail/reader';
import { createEmailDraft, draftDeliveryFields, GmailDraftRejected, type DraftResult } from '../gmail/drafts';
import { notifyDraftCreated, sendSystemAlert } from '../gchat/notify';
import { getClickUpListsMap, meetingInThread, upsertThreadContextState, CLOSED_BY_REPLY_SETTLE_MS, type ClosedByReply } from '../firestore/db';
import {
  abandonCompletionDraft, beginCompletionDelivery, claimCompletionDraft, draftJobKey,
  deferUnlinkedCompletionDraft, dueCompletionDrafts, enqueueCompletionDraft, finishCompletionDraft,
  linkedEmail, type CompletionDraftJob,
} from '../firestore/completion-draft-claims';
import { DASHBOARD_URL, clickupTaskUrl } from '../config';
import { getConfig } from '../firestore/config';
import { hasDirectReleaseTag, DIRECT_RELEASE_TRIGGER_STATUSES } from './direct-release';
import { getStatusMaps, meaningOf, movedOn, namedTriggers, statusesMeaning, STATUS_WORD, type Meaning, type StatusMap } from './statuses';
import { op } from '../profile/settings';

export function verifyClickUpSignature(rawBody: unknown, signature: unknown, secret: unknown): boolean {
  if ((!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') ||
      typeof signature !== 'string' || signature.length !== 64 || /[^0-9a-f]/i.test(signature) ||
      typeof secret !== 'string' || !secret.trim()) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

export interface ClickUpTaskState {
  taskId:        string;
  taskName:      string;
  status:        string;
  statusColor:   string;
  listId:        string;
  listName:      string;
  assignees:     string[];
  dueDate:       string | null;
  priority:      string | null;
  dateCreated:   string | null;
  dateClosed:    string | null;
  lastUpdated:   FirebaseFirestore.Timestamp;
  classificationId: string | null;
  messageId:        string | null;
  urgencyTier?:     'low' | 'medium' | 'high';
  suggestedMode?:   string;
}

export interface ClickUpWebhookEvent {
  event:          string;
  task_id?:       string;
  history_items?: HistoryItem[];
  webhook_id:     string;
}

interface HistoryItem {
  id:           string;
  type:         number;
  before?:      { status?: { status: string; color: string }; [key: string]: any };
  after?:       { status?: { status: string; color: string }; [key: string]: any };
  field:        string;
}

export async function handleClickUpWebhook(body: ClickUpWebhookEvent): Promise<void> {
  const { event, task_id } = body;

  if (!task_id) {
    logger.info('ClickUp webhook received with no task_id, skipping', { event });
    return;
  }

  logger.info('ClickUp webhook received', { event, task_id });

  switch (event) {
    case 'taskStatusUpdated':
    case 'taskUpdated':
    case 'taskCommentPosted':
      await syncTaskState(task_id);
      break;

    case 'taskDeleted':
      await markTaskDeleted(task_id);
      break;

    default:
      logger.info('Unhandled ClickUp event type', { event });
  }
}

export function resolveDraftTriggers(
  tags: Array<{ name?: string }> | readonly string[] | undefined,
  listId: string,
  cfg: { draftTriggerStatuses: string[]; perBrandDraftTriggers?: Record<string, string[]> },
  listsMap: Record<string, { clickupListId?: string; brandId?: string }>,
  meanings?: StatusMap,
): { triggerStatuses: string[]; isDirectRelease: boolean } {
  const isDirectRelease = hasDirectReleaseTag(tags);
  if (meanings) {
    const draftOn = isDirectRelease && meanings.draftOn.length ? ['live' as const] : meanings.draftOn;
    return { triggerStatuses: statusesMeaning(meanings, draftOn), isDirectRelease };
  }
  if (isDirectRelease) return { triggerStatuses: [...DIRECT_RELEASE_TRIGGER_STATUSES], isDirectRelease };
  const list = listId ? Object.values(listsMap).find(l => l.clickupListId === listId) : undefined;
  return { triggerStatuses: namedTriggers(list?.brandId, cfg), isDirectRelease };
}

export function completionDraftDue(args: {
  newStatus: string; previousStatus: string; triggerStatuses: readonly string[];
  closedByReply?: ClosedByReply | null; nowMs: number; meanings?: StatusMap;
}): { due: boolean; reopened: boolean } {
  // On a saved list, each ticked meaning gets its own reply: ready to check, then live. Two statuses that mean the same get one.
  const entered = args.triggerStatuses.includes(args.newStatus) &&
    (!args.triggerStatuses.includes(args.previousStatus) || (!!args.meanings && movedOn(args.meanings, args.previousStatus, args.newStatus)));
  const reopened = !!args.closedByReply && !args.triggerStatuses.includes(args.newStatus) &&
    args.nowMs - args.closedByReply.atMs > CLOSED_BY_REPLY_SETTLE_MS;
  return { due: entered && !args.closedByReply, reopened };
}

async function syncTaskState(taskId: string): Promise<void> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const res = await fetch(`https://api.clickup.com/api/v2/task/${taskId}`, { headers: { Authorization: token } });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    logger.warn('ClickUp API returned non-OK fetching task', { taskId, status: res.status, body: text.slice(0, 200) });
    return;
  }

  const task = await res.json() as any;

  const [classSnap, cfg, listsMap, maps] = await Promise.all([
    db.collection('classifications').where('taskId', '==', taskId).limit(1).get(),
    getConfig(),
    getClickUpListsMap(),
    getStatusMaps(),
  ]);

  const linked = classSnap.empty ? null : classSnap.docs[0];

  const newStatus = (task.status?.status ?? 'unknown').toLowerCase();

  const state: ClickUpTaskState = {
    taskId,
    taskName:    task.name           ?? '',
    status:      task.status?.status ?? 'unknown',
    statusColor: task.status?.color  ?? '#cccccc',
    listId:      task.list?.id       ?? '',
    listName:    task.list?.name     ?? '',
    assignees:   (task.assignees ?? []).map((a: any) => a.username ?? a.email ?? ''),
    dueDate:     task.due_date       ?? null,
    priority:    task.priority?.priority ?? null,
    dateCreated: task.date_created   ?? null,
    dateClosed:  task.date_closed    ?? null,
    lastUpdated: admin.firestore.Timestamp.now(),
    classificationId: linked ? linked.id         : null,
    messageId:        linked ? linked.data().messageId ?? null : null,
    ...(linked?.data().urgencyTier    ? { urgencyTier:   linked.data().urgencyTier as 'low' | 'medium' | 'high' } : {}),
    ...(linked?.data().suggested_mode ? { suggestedMode: linked.data().suggested_mode as string } : {}),
  };

  const meanings = maps.get(state.listId);
  const { triggerStatuses: DRAFT_TRIGGER_STATUSES, isDirectRelease } =
    resolveDraftTriggers(task.tags as Array<{ name?: string }> | undefined, state.listId, cfg, listsMap, meanings);
  const statusMeaning = meanings && meaningOf(meanings, newStatus);
  if (meanings && !statusMeaning) {
    logger.warn('This ClickUp status has no meaning yet, so no reply is drafted. Set it under Configure, Ticket statuses', { taskId, status: state.status, listId: state.listId });
  }
  if (isDirectRelease) {
    logger.info('Direct-release ticket — deployed-only draft trigger (production-direct; staging statuses suppressed)', { taskId });
  }

  const taskRef = db.collection('clickupTasks').doc(taskId);
  const queued = await db.runTransaction(async tx => {
    const previous = await tx.get(taskRef);
    const previousStatus = (previous.get('status') as string | undefined)?.toLowerCase() ?? '';
    const closedByReply = previous.get('closedByReply') as ClosedByReply | undefined;
    const { due, reopened } = completionDraftDue({
      newStatus, previousStatus, triggerStatuses: DRAFT_TRIGGER_STATUSES, closedByReply, nowMs: Date.now(), meanings,
    });
    if (!due && closedByReply && DRAFT_TRIGGER_STATUSES.includes(newStatus) && !DRAFT_TRIGGER_STATUSES.includes(previousStatus)) {
      logger.info(`Completion draft skipped: the ticket was closed by ${op.name}'s own reply`, { taskId, messageId: closedByReply.messageId });
    }
    const scheduled = due && await enqueueCompletionDraft(tx, {
      taskId, taskName: state.taskName, messageId: linkedEmail(state.messageId), triggerStatus: newStatus, isDirectRelease,
      ...(state.urgencyTier ? { urgencyTier: state.urgencyTier } : {}),
      ...(state.suggestedMode ? { suggestedMode: state.suggestedMode } : {}),
      ...(statusMeaning ? { statusMeaning } : {}),
    });
    tx.set(taskRef, { ...state, ...(reopened ? { closedByReply: admin.firestore.FieldValue.delete() } : {}) }, { merge: true });
    return scheduled;
  });
  logger.info('ClickUp task state synced', { taskId, status: state.status, linked: !!linked, completionDraftQueued: queued });
}

/** Writes one queued draft. Two at once are safe: only the first gets the claim. */
export async function runQueuedDraft(job: CompletionDraftJob): Promise<void> {
  let messageId = linkedEmail(job.messageId);
  if (!messageId) {
    const matches = await db.collection('classifications').where('taskId', '==', job.taskId).limit(10).get();
    messageId = matches.docs.map(doc => linkedEmail(doc.get('messageId'))).find(Boolean) ?? null;
    if (!messageId) {
      await deferUnlinkedCompletionDraft(job);
      return;
    }
  }
  await handleDraftTrigger(job.taskId, { ...job, messageId }, job.triggerStatus, job.isDirectRelease, { respectSchedule: true, receipt: job.receipt });
}

/** Picks up what the worker did not finish: a failed draft, or a ticket still waiting for its email. */
export async function runCompletionDraftSweep(): Promise<void> {
  const jobs = await dueCompletionDrafts();
  const outcomes = await Promise.allSettled(jobs.map(runQueuedDraft));
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'rejected') {
      logger.error('Completion draft sweep failed for task', { taskId: jobs[index].taskId, error: outcome.reason });
    }
  });
}

export type CompletionDraftOutcome =
  'draft-created' | 'scheduled' | 'already-claimed' | 'completed' |
  'no-linked-email' | 'email-unavailable' | 'retryable-failure' | 'uncertain';

export async function handleDraftTrigger(
  taskId: string,
  state: Pick<ClickUpTaskState, 'messageId' | 'taskName' | 'urgencyTier' | 'suggestedMode'> & { statusMeaning?: Meaning },
  triggerStatus: string,
  isDirectRelease = false,
  options: { forceDraft?: boolean; respectSchedule?: boolean; receipt?: { taskUrl: string } } = {},
): Promise<CompletionDraftOutcome> {
  const { messageId, taskName } = state;
  if (!messageId) return 'no-linked-email';

  const claimKey = draftJobKey({ taskId, triggerStatus, messageId, receipt: options.receipt });
  const claim = await claimCompletionDraft(claimKey, options.respectSchedule, options.receipt ? undefined : taskId);
  const alertUncertain = () => sendSystemAlert(
    options.receipt ? 'Receipt reply needs review' : 'Completion reply needs review',
    `Check the Gmail thread and automatic queue for task ${taskId} (${triggerStatus}) before retrying.`,
    'warning',
  ).catch(error => logger.warn('Completion review alert could not be delivered', { taskId, error }));
  if (claim.state !== 'owned') {
    if (claim.state === 'uncertain' && 'newlyUncertain' in claim) await alertUncertain();
    return claim.state;
  }

  const { owner } = claim;
  const taskUrl = options.receipt?.taskUrl ?? clickupTaskUrl(taskId);
  let email;
  let taskComments;
  try {
    [email, taskComments] = await Promise.all([fetchEmailByMessageId(messageId), options.receipt ? Promise.resolve([]) : fetchTaskComments(taskId)]);
  } catch {
    logger.warn('Could not fetch email or comments for completion draft', { taskId, messageId });
    await abandonCompletionDraft(claimKey, owner, true);
    return 'retryable-failure';
  }
  if (!email) {
    await abandonCompletionDraft(claimKey, owner, true);
    return 'email-unavailable';
  }

  const meeting = options.receipt ? null : await meetingInThread(email.threadId).catch(() => null);
  const recordContext = {
    taskId, taskName, taskUrl, toEmail: email.fromEmail, toName: email.from || email.fromEmail,
    triggerStatus, threadId: email.threadId,
    ...(email.sender.brand ? { brandId: email.sender.brand as string } : {}),
  };
  const reviewRecord = {
    ...recordContext, subject: email.subject, draftId: '', draftUrl: '', delivery: 'uncertain' as const,
    autoSent: false,
    deliveryError: 'Check the Gmail thread and automatic send queue before creating another reply.',
  };
  let deliveryStarted = false;
  let draft: DraftResult;
  let docId: string;
  try {
    draft = await createEmailDraft({
      toEmail: email.fromEmail,
      toName: email.from,
      subject: email.subject,
      emailBody: email.body,
      taskName,
      taskComments,
      threadId: email.threadId,
      messageId: email.messageId,
      meetingAlreadyScheduled: meeting?.upcoming,
      meetingHandledSeparately: Boolean(meeting && !meeting.upcoming),
      brandId: email.sender.brand,
      isDirectRelease,
      isReceiptAck: Boolean(options.receipt),
      urgencyTier: state.urgencyTier,
      suggestedMode: state.suggestedMode,
      // What the client may be told goes by the meaning. Without one it goes by the status's own name.
      ticketStatusAtCallTime: state.statusMeaning ? STATUS_WORD[state.statusMeaning] : triggerStatus,
      forceDraft: options.forceDraft,
      beforeDelivery: async () => {
        await beginCompletionDelivery(claimKey, owner, { operatorRecord: reviewRecord, messageId });
        deliveryStarted = true;
      },
    });

    const record = { ...recordContext, subject: draft.subject, body: draft.body, ...draftDeliveryFields(draft) };
    docId = await finishCompletionDraft(claimKey, owner, record).catch(() =>
      finishCompletionDraft(claimKey, owner, record));
  } catch (err) {
    const safeToRetry = !deliveryStarted || err instanceof GmailDraftRejected;
    await abandonCompletionDraft(claimKey, owner, safeToRetry)
      .catch(error => logger.error('Could not update completion draft claim', { taskId, error }));
    logger.warn('Could not finish completion reply', { taskId, triggerStatus, safeToRetry, err: (err as Error)?.message });
    if (safeToRetry) {
      await sendSystemAlert('Draft not created', `Task ${taskId} (${triggerStatus}): the draft failed and will retry on the next eligible catch-up.`, 'warning')
        .catch(error => logger.warn('Completion draft failure alert could not be delivered', { taskId, error }));
      return 'retryable-failure';
    }

    await alertUncertain();
    return 'uncertain';
  }

  const recipient = email;
  const followups: Promise<unknown>[] = [
    import('../skills/pangram-check').then(({ scoreDraftAsync }) => scoreDraftAsync(docId, draft.subject, draft.body)),
    import('../personas/extractor').then(({ extractPersona }) =>
      extractPersona(recipient.fromEmail, recipient.sender.brand ?? 'unknown', db)),
  ];
  const unfinished = !!state.statusMeaning && ['waiting', 'working', 'checking'].includes(state.statusMeaning);
  if (!options.receipt && !unfinished) followups.push(upsertThreadContextState(email.threadId, { latestTaskStatus: 'closed' }));
  if (!options.receipt && draft.delivery === 'draft') {
    followups.push(notifyDraftCreated({
      taskName,
      taskUrl,
      clientFrom: email.from,
      clientEmail: email.fromEmail,
      subject: draft.subject,
      draftUrl: draft.draftUrl,
      triggerStatus,
      ...(state.statusMeaning ? { statusLabel: triggerStatus } : {}),
      dashboardUrl: DASHBOARD_URL,
    }));
  }
  for (const result of await Promise.allSettled(followups)) {
    if (result.status === 'rejected') logger.warn('Completion reply follow-up failed', { taskId, error: result.reason });
  }

  logger.info('Completion reply prepared', { taskId, delivery: draft.delivery, triggerStatus });
  return draft.delivery === 'draft' ? 'draft-created' : 'scheduled';
}

async function fetchTaskComments(taskId: string): Promise<string[]> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');
  const res = await fetch(`https://api.clickup.com/api/v2/task/${taskId}/comment`, {
    headers: { Authorization: token },
  });
  if (!res.ok) throw new Error(`ClickUp comments request rejected (${res.status})`);

  const data = await res.json() as { comments?: { comment_text?: string }[] };
  return (data.comments ?? []).flatMap(comment =>
    typeof comment.comment_text === 'string' && comment.comment_text.trim()
      ? [comment.comment_text.trim().slice(0, 400)]
      : []).slice(0, 10);
}

async function markTaskDeleted(taskId: string): Promise<void> {
  await db.collection('clickupTasks').doc(taskId).set(
    { status: 'deleted', lastUpdated: admin.firestore.Timestamp.now() },
    { merge: true }
  );
  logger.info('ClickUp task marked deleted', { taskId });
}

export async function registerWebhook(endpointUrl: string, teamId: string): Promise<{ id: string; secret: string }> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const res = await fetch(`https://api.clickup.com/api/v2/team/${teamId}/webhook`, {
    method: 'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: endpointUrl,
      events: [
        'taskStatusUpdated',
        'taskUpdated',
        'taskCommentPosted',
        'taskDeleted',
      ],
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp webhook registration failed: ${res.status} ${text.slice(0, 300)}`);
  }

  const data = await res.json() as any;
  return { id: data.id, secret: data.webhook?.secret ?? '' };
}

export async function getTaskState(taskId: string): Promise<ClickUpTaskState | null> {
  const doc = await db.collection('clickupTasks').doc(taskId).get();
  return doc.exists ? (doc.data() as ClickUpTaskState) : null;
}

export async function getTasksByList(listId: string): Promise<ClickUpTaskState[]> {
  const snap = await db.collection('clickupTasks')
    .where('listId', '==', listId)
    .orderBy('lastUpdated', 'desc')
    .limit(50)
    .get();
  return snap.docs.map(d => d.data() as ClickUpTaskState);
}
