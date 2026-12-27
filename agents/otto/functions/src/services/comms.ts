import { createHash, randomUUID } from 'node:crypto';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COLLECTIONS, type MailDeliveryStatus, type MessageType, type NotifyParentsInput, type ParentId, type RecipientStatuses } from '../lib/types';
import { ServiceError } from '../lib/errors';
import { sendEmail, smtpUser, validMailMessageId, type EmailReceipt } from '../lib/email';
import { isParent, meetUrl, parentAddressMap, parentIds, storedMessageParticipants } from '../lib/parents';
import { settings } from '../profile/settings';

const RATE_WINDOW_MS = 60_000;
const SEND_WINDOW_MS = 45_000;
const DOC_ID = /^[A-Za-z0-9_-]{1,160}$/;
const docId = z.string().regex(DOC_ID);
const inputSchema = z.strictObject({
  operationId: z.uuid().transform(value => value.toLowerCase()),
  to: z.string().refine(to => to === 'both' || isParent(to)),
  people: z.array(z.string().refine(isParent)).min(2).refine(ids => new Set(ids).size === ids.length).optional(),
  urgency: z.enum(['normal', 'now', 'emergency']),
  method: z.enum(['chat', 'facechat', 'email']).optional(),
  body: z.string().max(1000).trim().optional(),
  replyToMessageId: docId.optional(),
  conversationId: docId.optional(),
}).refine(input => !input.conversationId || !!input.replyToMessageId)
  .refine(input => !input.people || input.to === 'both');

export function parseNotifyParentsInput(value: unknown): NotifyParentsInput {
  const parsed = inputSchema.safeParse(value);
  if (!parsed.success) throw new ServiceError('invalid-argument', 'Invalid parent notification or reply.');
  return parsed.data;
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c] ?? c);
}

function renderEmail(input: NotifyParentsInput, emergency: boolean, meeting: string | null): string {
  const child = escapeHtml(settings.childName);
  const isCall = input.method === 'facechat';
  const body = input.body || (isCall ? 'wants to video chat with you.' : '(no message)');
  const banner = emergency
    ? `<p style="color:#dc2626;font-weight:700;font-size:18px">🚨 Emergency — ${child} needs you now.</p>`
    : '';
  const meet = meeting
    ? `<p style="margin:18px 0"><a href="${escapeHtml(meeting)}" style="background:#14b8a6;color:#04121a;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">📹 Join the Face Chat →</a></p>`
    : '';
  return `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:16px;line-height:1.5;color:#17233d">
    ${banner}
    <p style="margin:0 0 6px"><strong>${child}</strong>${isCall ? '' : ' says:'}</p>
    <blockquote style="border-left:3px solid #14b8a6;margin:0;padding:8px 16px;color:#33415a">${escapeHtml(body)}</blockquote>
    ${meet}
    <p style="color:#8894ad;font-size:13px;margin-top:20px">Reply to this email to message ${child} back. — sent by Otto</p>
  </div>`;
}

export interface NotifyResult {
  messageId: string;
  /** True when SMTP has accepted the message for every intended parent. */
  delivered: boolean;
  status: MailDeliveryStatus;
  recipients: RecipientStatuses;
}

interface MailOperation {
  fingerprint: string;
  phase: 'reserved' | 'sending' | 'complete';
  recipients: RecipientStatuses;
  addresses: Partial<Record<ParentId, string>>;
  sender: string | null;
  emailMessageId: string | null;
  inReplyTo: string | null;
  meeting: string | null;
  owner?: string;
  attemptExpiresAt?: number;
  expired?: boolean;
}

function deliveryResult(messageId: string, recipients: RecipientStatuses): NotifyResult {
  const values = Object.values(recipients);
  const delivered = values.length > 0 && values.every(value => value === 'accepted');
  const status = delivered ? 'accepted'
    : values.includes('pending') ? 'pending'
    : values.includes('accepted') ? 'partial'
    : values.includes('unknown') ? 'unknown' : 'failed';
  return { messageId, delivered, status, recipients };
}

async function replyContext(tx: Transaction, db: Firestore, input: NotifyParentsInput, intended: ParentId[]) {
  const fresh = { conversationId: input.operationId, inReplyTo: null };
  if (!input.replyToMessageId) return fresh;

  const messages = db.collection(COLLECTIONS.messages);
  const repliedTo = (await tx.get(messages.doc(input.replyToMessageId))).data();
  if (!repliedTo || (!isParent(repliedTo.from) && repliedTo.from !== 'otto-device') ||
      repliedTo.deliveryStatus === 'pending' || repliedTo.deliveryStatus === 'failed') {
    throw new ServiceError('failed-precondition', 'The replied-to message is unavailable.');
  }
  const conversationId: unknown = repliedTo.conversationId ?? input.replyToMessageId;
  if (typeof conversationId !== 'string' || !DOC_ID.test(conversationId) ||
      (input.conversationId && input.conversationId !== conversationId)) {
    throw new ServiceError('failed-precondition', 'The replied-to conversation has changed.');
  }

  let participants = storedMessageParticipants(repliedTo);
  if (repliedTo.participants === undefined && isParent(repliedTo.from) &&
      conversationId !== input.replyToMessageId) {
    const root = (await tx.get(messages.doc(conversationId))).data();
    if (root) {
      participants = storedMessageParticipants(root);
      if (!participants.includes(repliedTo.from)) {
        throw new ServiceError('failed-precondition', 'The replied-to conversation has inconsistent participants.');
      }
    }
  }
  if (participants.join(',') !== intended.join(',')) {
    throw new ServiceError('failed-precondition', 'The selected recipients do not match this conversation.');
  }
  return { conversationId, inReplyTo: validMailMessageId(repliedTo.emailMessageId) ? repliedTo.emailMessageId : null };
}

function outcomes(op: MailOperation, receipt: EmailReceipt): RecipientStatuses {
  const accepted = new Set(receipt.accepted.map(value => value.toLowerCase()));
  const failed = new Set(receipt.failed.map(value => value.toLowerCase()));
  const result = { ...op.recipients };
  for (const id of Object.keys(op.addresses)) {
    if (result[id] !== 'pending') continue;
    const address = op.addresses[id]!;
    result[id] = accepted.has(address) && !failed.has(address) ? 'accepted'
      : failed.has(address) && !accepted.has(address) ? 'failed' : 'unknown';
  }
  return result;
}

export async function notifyParentsCore(
  db: Firestore,
  raw: NotifyParentsInput,
  now: Date,
  monotonicNow: () => number = () => performance.now(),
): Promise<NotifyResult> {
  const started = monotonicNow();
  const input = parseNotifyParentsInput(raw);
  const messageId = input.operationId;
  const intended = parentIds(input.to, input.people);
  const emergency = input.urgency === 'emergency';
  const operations = db.collection(COLLECTIONS.mailOperations);
  const ref = operations.doc(messageId);
  const projection = db.collection(COLLECTIONS.messages).doc(messageId);
  const rate = operations.doc('normal-rate');
  const nowMs = now.getTime();
  const fingerprint = createHash('sha256').update(JSON.stringify([
    input.to, input.urgency, input.method ?? null, input.body ?? '', input.replyToMessageId ?? null, input.conversationId ?? null,
    ...(input.people ? [intended] : []),
  ])).digest('hex');

  await db.runTransaction(async tx => {
    const prior = (await tx.get(ref)).data() as MailOperation | undefined;
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new ServiceError('failed-precondition', 'This send ID belongs to a different message.');
      return;
    }
    const { conversationId, inReplyTo } = await replyContext(tx, db, input, intended);
    const rateState = emergency ? undefined : (await tx.get(rate)).data();
    const recent: number[] = Array.isArray(rateState?.slots) ? rateState.slots
      .filter((value): value is number => typeof value === 'number' && value > nowMs - RATE_WINDOW_MS) : [];
    if (recent.length >= 3) throw new ServiceError('resource-exhausted', 'Hang on a moment before sending again.');

    const configured = parentAddressMap();
    const sender = smtpUser();
    const meeting = input.method === 'facechat' ? meetUrl() : null;
    const addresses: MailOperation['addresses'] = {};
    const recipients: RecipientStatuses = {};
    for (const id of intended) {
      if (sender && meeting !== undefined && configured[id]) {
        addresses[id] = configured[id];
        recipients[id] = 'pending';
      } else recipients[id] = 'failed';
    }
    const phase = Object.keys(addresses).length ? 'reserved' : 'complete';
    const emailMessageId = phase === 'reserved' ? `<otto-${messageId}@${sender!.split('@')[1]}>` : null;
    if (!emergency) tx.set(rate, { slots: [...recent, nowMs] });
    tx.create(ref, { fingerprint, phase, addresses, recipients, sender: sender ?? null, emailMessageId, inReplyTo, meeting: meeting ?? null });
    const type: MessageType = input.method === 'facechat' ? 'call_request' : emergency ? 'emergency' : 'text';
    const initial = deliveryResult(messageId, recipients);
    tx.create(projection, {
      from: 'otto-device', to: input.to, type, channel: emergency ? 'emergency' : 'normal',
      urgency: input.urgency, method: input.method ?? null, body: input.body ?? '',
      conversationId, inReplyTo, participants: intended, emailMessageId,
      createdAt: FieldValue.serverTimestamp(), deliveredAt: null, ackedAt: null, ackedBy: null,
      deliveryStatus: initial.status, recipientStatuses: initial.recipients,
    });
  });

  const owner = randomUUID();
  const persistOutcome = async (tx: Transaction, recipients: RecipientStatuses, expired = false) => {
    const publicRow = await tx.get(projection);
    const result = deliveryResult(messageId, recipients);
    tx.update(ref, { phase: 'complete', recipients, expired });
    if (publicRow.exists) tx.update(projection, {
      deliveryStatus: result.status, recipientStatuses: recipients,
      deliveredAt: result.delivered ? FieldValue.serverTimestamp() : null,
    });
    return result;
  };
  const claim = await db.runTransaction(async tx => {
    const op = (await tx.get(ref)).data() as MailOperation;
    if (op.phase === 'reserved') {
      tx.update(ref, { phase: 'sending', owner, attemptExpiresAt: nowMs + SEND_WINDOW_MS });
      return { op } as const;
    }
    if (op.phase === 'sending' && (op.attemptExpiresAt ?? 0) <= nowMs) {
      return { result: await persistOutcome(tx, outcomes(op, { accepted: [], failed: [] }), true) } as const;
    }
    return { result: deliveryResult(messageId, op.recipients) } as const;
  });
  if ('result' in claim && claim.result) return claim.result;
  const op = claim.op!;
  const { childName } = settings;
  const subject = emergency ? `🚨 ${childName} needs you now`
    : input.method === 'facechat' ? `${childName} wants to Face Chat 📹` : `A message from ${childName}`;
  const stillInTime = monotonicNow() - started < SEND_WINDOW_MS;
  const sameMeeting = input.method !== 'facechat' || meetUrl() === op.meeting;
  const currentAddresses = parentAddressMap();
  const sameSender = smtpUser() === op.sender;
  const to: string[] = [];
  const failed: string[] = [];
  for (const id of intended) {
    const address = op.addresses[id];
    if (!address) continue;
    if (stillInTime && sameMeeting && sameSender && currentAddresses[id] === address) to.push(address);
    else failed.push(address);
  }
  let receipt: EmailReceipt = { accepted: [], failed };
  if (to.length) {
    try {
      const sent = await sendEmail({
        to: [...new Set(to)], subject: op.inReplyTo ? `Re: ${subject}` : subject,
        html: renderEmail(input, emergency, op.meeting), messageId: op.emailMessageId!,
        ...(op.inReplyTo ? { inReplyTo: op.inReplyTo } : {}),
      });
      receipt = { accepted: sent.accepted, failed: [...failed, ...sent.failed] };
    } catch { /* Preserve known failures. The attempted recipients still lack a receipt. */ }
  }

  const finalized = () => db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as MailOperation;
    if (current.owner !== owner || (current.phase !== 'sending' && !current.expired)) return deliveryResult(messageId, current.recipients);
    // Only the original owner can refine an expiry, and only with its original SMTP evidence.
    return persistOutcome(tx, outcomes(op, receipt));
  });
  try {
    return await finalized().catch(finalized);
  } catch {
    return deliveryResult(messageId, outcomes(op, { accepted: [], failed: [] }));
  }
}

/**
 * Settle sends whose worker died mid-flight (an instance killed during SMTP). Past its window an
 * operation still `sending` can no longer be refined, so its pending recipients become `unknown`
 * (Otto cannot know whether Gmail took it) and the message row stops showing "sending". Runs on the
 * evaluateSchedules minute tick; the original owner can't race it, because it only finalizes while
 * still inside the same window.
 */
export async function sweepStuckMailOperations(db: Firestore, now: Date, limit = 20): Promise<number> {
  const operations = db.collection(COLLECTIONS.mailOperations);
  const stuck = await operations.where('phase', '==', 'sending').limit(limit).get();
  let settled = 0;
  for (const doc of stuck.docs) {
    const done = await db.runTransaction(async tx => {
      const op = (await tx.get(doc.ref)).data() as MailOperation | undefined;
      if (!op || op.phase !== 'sending' || (op.attemptExpiresAt ?? 0) > now.getTime()) return false;
      const recipients = outcomes(op, { accepted: [], failed: [] });
      const projection = db.collection(COLLECTIONS.messages).doc(doc.id);
      const publicRow = await tx.get(projection);
      const result = deliveryResult(doc.id, recipients);
      tx.update(doc.ref, { phase: 'complete', recipients, expired: true });
      if (publicRow.exists) tx.update(projection, { deliveryStatus: result.status, recipientStatuses: recipients, deliveredAt: null });
      return true;
    });
    if (done) settled++;
  }
  return settled;
}
