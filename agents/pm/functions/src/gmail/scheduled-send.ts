import * as logger from 'firebase-functions/logger';
import { admin } from '../firestore/admin';
import { beginAutoSend, claimAutoSend, finishAutoSend, getDueAutoSendIds } from '../firestore/auto-send-queue';
import { sendSystemAlert } from '../gchat/notify';
import { getGmailApi } from './auth';
import { hasHumanReplyAfter } from './reader';
import { gmailWriteRejection } from './write-error';

type ClaimedItem = NonNullable<Awaited<ReturnType<typeof claimAutoSend>>>;
const RETRY_MS = 5 * 60_000;
const MAX_SEND_ATTEMPTS = 5;

function identifiedMessage(raw: string, messageId: string): string {
  const mime = Buffer.from(raw, 'base64url').toString('utf8');
  return Buffer.from(`Message-ID: <${messageId}>\r\nX-Rupert-Delivery-Attempt: ${messageId}\r\n${mime}`).toString('base64url');
}

async function markOriginalUnread(messageId: string): Promise<void> {
  await getGmailApi().users.messages.modify({
    userId: 'me',
    id: messageId,
    requestBody: { addLabelIds: ['UNREAD'] },
  }).catch(() => undefined);
}

async function recordSent(item: ClaimedItem, status: 'sending' | 'checking', sentMessageId: string) {
  const recorded = await finishAutoSend(item, status, {
    status: 'sent',
    sentMessageId,
    lastError: null,
    deliveryState: { delivery: 'sent', autoSent: true, sentMessageId, deliveryError: null },
  });
  if (recorded) await markOriginalUnread(item.messageId);
}

async function findSentThreadAttempt(item: ClaimedItem): Promise<string | null> {
  const thread = await getGmailApi().users.threads.get({
    userId: 'me',
    id: item.threadId,
    format: 'metadata',
    metadataHeaders: ['Message-ID', 'X-Rupert-Delivery-Attempt'],
  });
  const matching = (thread.data.messages ?? []).filter(message => message.id && message.labelIds?.includes('SENT') &&
    message.payload?.headers?.some(header => {
      const name = header.name?.toLowerCase();
      return (name === 'message-id' && header.value?.trim() === `<${item.attemptMessageId}>`) ||
        (name === 'x-rupert-delivery-attempt' && header.value?.trim() === item.attemptMessageId);
    }));
  return matching.length === 1 ? matching[0].id ?? null : null;
}

async function reconcileSend(item: ClaimedItem) {
  const search = item.attemptMessageId ? `rfc822msgid:<${item.attemptMessageId}>` : '';
  let detail = 'Gmail did not return a unique Sent message for this attempt.';
  let sentMessageId: string | null | undefined;
  let ambiguous = false;
  if (search) {
    try {
      const result = await getGmailApi().users.messages.list({
        userId: 'me',
        labelIds: ['SENT'],
        q: search,
        maxResults: 2,
      });
      const messages = result.data.messages ?? [];
      ambiguous = messages.length > 1 || !!result.data.nextPageToken;
      if (!ambiguous && messages.length === 1) sentMessageId = messages[0].id;
    } catch {
      detail = 'Gmail Sent could not be checked for this attempt.';
    }
  }
  if (!sentMessageId && search && !ambiguous) {
    try {
      sentMessageId = await findSentThreadAttempt(item);
    } catch {
      detail = 'Gmail Sent could not be checked for this attempt.';
    }
  }
  if (sentMessageId) {
    await recordSent(item, 'checking', sentMessageId);
    return;
  }
  const action = search ? `Search Gmail Sent for ${search} and check the thread before retrying.` : 'Check the Gmail thread before retrying.';
  if (await finishAutoSend(item, 'checking', {
    status: 'uncertain',
    lastError: detail,
    deliveryState: { delivery: 'uncertain', autoSent: false, deliveryError: `${detail} ${action}` },
  })) {
    logger.error('Automatic email delivery uncertain', { queueId: item.id, attemptMessageId: item.attemptMessageId });
    await sendSystemAlert('Email delivery needs review', action, 'warning');
  }
}

function retryAfterMs(error: unknown): number {
  const headers = (error as { response?: { headers?: Headers } } | null)?.response?.headers;
  const value = headers?.get?.('retry-after');
  if (!value) return 0;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

async function sendWhenAllowed(item: ClaimedItem) {
  const gmail = getGmailApi();
  const supersededBy = await hasHumanReplyAfter(
    item.threadId, item.messageId, item.contextReadStartedAtMs ?? item.createdAt.toMillis(), item.contextMessageIds,
  );
  if (supersededBy) {
    await finishAutoSend(item, 'preparing', {
      status: 'superseded',
      supersededBy: {
        messageId: supersededBy.messageId,
        author: supersededBy.author,
        internalDate: supersededBy.internalDate,
      },
      supersededReason: `A later reply from ${supersededBy.author} changed the thread.`,
      deliveryState: { delivery: 'superseded', autoSent: false, deliveryError: null },
    });
    return;
  }

  const attempt = await beginAutoSend(item);
  if (!attempt) return;

  let sentMessageId: string | null | undefined;
  try {
    const result = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw: identifiedMessage(item.raw, attempt.attemptMessageId), threadId: item.threadId },
    }, { retry: false });
    sentMessageId = result.data.id;
  } catch (error) {
    const rejection = gmailWriteRejection(error);
    if (rejection === 'uncertain') {
      logger.warn('Gmail send acknowledgement unavailable', { queueId: item.id, attemptMessageId: attempt.attemptMessageId });
      return;
    }

    if (rejection === 'retryable' && attempt.attemptCount < MAX_SEND_ATTEMPTS) {
      const delayMs = Math.max(RETRY_MS * 2 ** (attempt.attemptCount - 1), retryAfterMs(error));
      await finishAutoSend(item, 'sending', {
        status: 'pending',
        scheduledAt: admin.firestore.Timestamp.fromMillis(Date.now() + delayMs),
        lastError: 'Gmail rate limited the request.',
        deliveryState: { delivery: 'scheduled', autoSent: false, deliveryError: 'Waiting for Gmail rate limit to clear.' },
      });
      return;
    }

    const detail = 'Gmail rejected the automatic email request.';
    if (await finishAutoSend(item, 'sending', {
      status: 'failed',
      lastError: detail,
      deliveryState: { delivery: 'failed', autoSent: false, deliveryError: detail },
    })) {
      await sendSystemAlert('Automatic email failed', `Gmail rejected queue item ${item.id}.`, 'warning');
    }
    return;
  }

  if (sentMessageId) await recordSent(item, 'sending', sentMessageId);
}

export async function runScheduledEmailSweep(): Promise<void> {
  for (const id of await getDueAutoSendIds()) {
    try {
      const item = await claimAutoSend(id, undefined, queueId => sendSystemAlert(
        'Legacy automatic reply held',
        `Queue item ${queueId} needs a fresh reply after reviewing the Gmail thread. Its original draft context was unavailable.`,
        'warning',
      ));
      if (!item) continue;
      if (item.status === 'checking') await reconcileSend(item);
      else await sendWhenAllowed(item);
    } catch (error) {
      logger.warn('Automatic email work deferred after error', { queueId: id, error: (error as Error)?.message });
    }
  }
}
