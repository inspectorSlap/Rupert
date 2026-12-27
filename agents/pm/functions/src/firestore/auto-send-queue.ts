import { randomUUID } from 'node:crypto';
import { admin, db } from './admin';
import { CONFIG_DOC } from './config';
import type { PendingAutoSendDoc } from './db';
import { shouldAutoSend } from '../gmail/response-mode';
import { GMAIL_USER } from '../config';

const LEASE_MS = 10 * 60_000;
const HOLD_MS = 5 * 60_000;
export const AUTO_SEND_FRESHNESS_MS = 24 * 60 * 60_000;
const LEGACY_AUTO_SEND_MAX_MS = 8 * AUTO_SEND_FRESHNESS_MS;
const BATCH_LIMIT = 20;
const QUEUE = 'pendingAutoSend';
type QueueStatus = PendingAutoSendDoc['status'];
type DeliveryState = NonNullable<PendingAutoSendDoc['deliveryState']>;
type ClaimedItem = PendingAutoSendDoc & { id: string; owner: string };

const nowStamp = (ms: number) => admin.firestore.Timestamp.fromMillis(ms);

export async function getDueAutoSendIds(nowMs = Date.now()): Promise<string[]> {
  const statuses: QueueStatus[] = ['sending', 'checking', 'preparing', 'pending'];
  const pages = await Promise.all(statuses.map(status => db.collection(QUEUE)
    .where('status', '==', status)
    .where('scheduledAt', '<=', nowStamp(nowMs))
    .limit(BATCH_LIMIT)
    .get()));
  return pages.flatMap(page => page.docs.map(doc => doc.id));
}

export async function claimAutoSend(
  id: string,
  nowMs = Date.now(),
  onLegacyHold?: (id: string) => Promise<void>,
): Promise<ClaimedItem | null> {
  const ref = db.collection(QUEUE).doc(id);
  const owner = randomUUID();
  const claimed = await db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data() as PendingAutoSendDoc | undefined;
    if (!row || row.scheduledAt.toMillis() > nowMs ||
        !['pending', 'preparing', 'sending', 'checking'].includes(row.status)) return null;
    const status = row.status === 'pending' || row.status === 'preparing' ? 'preparing' : 'checking';
    if (status === 'preparing') {
      if (row.contextReadStartedAtMs == null) {
        await parkAutoSend(tx, id, row, 'This reply predates thread context tracking. Review the thread and create a fresh reply.');
        return 'legacy-held' as const;
      }
      if (!await allowOrHold(tx, id, row, nowMs)) return null;
    }
    const claimed = { status, owner, scheduledAt: nowStamp(nowMs + LEASE_MS) } as const;
    tx.update(ref, claimed);
    return { ...row, ...claimed, id };
  });
  if (claimed === 'legacy-held') {
    await onLegacyHold?.(id);
    return null;
  }
  return claimed;
}

async function updateDeliveryRecord(
  tx: FirebaseFirestore.Transaction,
  id: string,
  row: PendingAutoSendDoc,
  state: DeliveryState,
) {
  const drafts = db.collection('emailDrafts');
  const linked = await tx.get(drafts.doc(`auto-send-${id}`));
  if (linked.exists) {
    tx.update(linked.ref, state);
    return;
  }
  if (row.contextReadStartedAtMs == null) {
    const legacy = await tx.get(drafts.where('draftId', '==', id).limit(1));
    const card = legacy.docs[0];
    if (card?.get('draftUrl') === '') {
      tx.update(card.ref, { ...state, autoSendQueueId: id });
      return;
    }
  }

  tx.set(linked.ref, {
    taskId: row.taskId ?? '',
    taskName: row.taskName ?? row.subject,
    taskUrl: '',
    toEmail: row.toEmail,
    toName: row.toEmail,
    subject: row.subject,
    body: row.body,
    threadId: row.threadId,
    triggerStatus: 'automatic_reply',
    draftId: '',
    draftUrl: '',
    autoSendQueueId: id,
    createdAt: row.createdAt,
    dismissed: false,
    ...state,
  });
}

async function parkAutoSend(
  tx: FirebaseFirestore.Transaction,
  id: string,
  row: PendingAutoSendDoc,
  detail: string,
): Promise<void> {
  const deliveryState: DeliveryState = { delivery: 'held', autoSent: false, deliveryError: detail };
  await updateDeliveryRecord(tx, id, row, deliveryState);
  tx.update(db.collection(QUEUE).doc(id), { status: 'held', lastError: detail, deliveryState });
}

async function allowOrHold(
  tx: FirebaseFirestore.Transaction,
  id: string,
  row: PendingAutoSendDoc,
  nowMs: number,
): Promise<boolean> {
  const sendBy = row.sendBy?.toMillis() ?? row.createdAt.toMillis() + LEGACY_AUTO_SEND_MAX_MS;
  if (nowMs >= sendBy) {
    await parkAutoSend(tx, id, row, 'This reply expired while waiting to send. Review the thread and create a fresh reply.');
    return false;
  }

  const config = await tx.get(db.doc(CONFIG_DOC));
  if (shouldAutoSend(config.get('responseMode'), row.brandId)) return true;

  const deliveryState: DeliveryState = { delivery: 'held', autoSent: false, deliveryError: null };
  if (row.deliveryState?.delivery !== 'held') await updateDeliveryRecord(tx, id, row, deliveryState);
  tx.update(db.collection(QUEUE).doc(id), { status: 'pending', scheduledAt: nowStamp(Math.min(nowMs + HOLD_MS, sendBy)), deliveryState });
  return false;
}

export async function beginAutoSend(item: ClaimedItem, nowMs = Date.now()) {
  const ref = db.collection(QUEUE).doc(item.id);
  const attemptMessageId = `rupert-${randomUUID()}@${GMAIL_USER.split('@')[1]}`;
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data() as PendingAutoSendDoc | undefined;
    if (row?.owner !== item.owner || row.status !== 'preparing' || row.scheduledAt.toMillis() <= nowMs) return null;

    if (!await allowOrHold(tx, item.id, row, nowMs)) return null;

    const deliveryState: DeliveryState = { delivery: 'sending', autoSent: false, deliveryError: null };
    await updateDeliveryRecord(tx, item.id, row, deliveryState);
    const attemptCount = (row.attemptCount ?? 0) + 1;
    tx.update(ref, {
      status: 'sending',
      scheduledAt: nowStamp(nowMs + LEASE_MS),
      attemptCount,
      attemptMessageId,
      deliveryState,
    });
    return { attemptCount, attemptMessageId };
  });
}

type FinishUpdate = Pick<PendingAutoSendDoc, 'status' | 'scheduledAt' | 'lastError' |
  'sentMessageId' | 'supersededBy' | 'supersededReason' | 'deliveryState'>;

export async function finishAutoSend(
  item: ClaimedItem,
  expectedStatus: 'preparing' | 'sending' | 'checking',
  update: Omit<FinishUpdate, 'scheduledAt'> & { scheduledAt?: FinishUpdate['scheduledAt'] },
): Promise<boolean> {
  const ref = db.collection(QUEUE).doc(item.id);
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data() as PendingAutoSendDoc | undefined;
    if (row?.owner !== item.owner || row.status !== expectedStatus) return false;
    if (update.deliveryState) await updateDeliveryRecord(tx, item.id, row, update.deliveryState);
    tx.update(ref, update);
    return true;
  });
}
