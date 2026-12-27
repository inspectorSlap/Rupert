import { isParent, PARENT_IDS, recipients as recipientsOf } from './parents';
import type { MailDeliveryStatus, MessageChannel, NotifyTarget, ParentId, ParentMailReceipt, ReplyContext, SendParentMail } from '../types';

const KEY = 'otto-parent-mail-drafts-v1';
const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_DRAFTS = 12;
export const MAX_MAIL_CHARS = 1_000;
export const MAIL_STATUSES = ['accepted', 'partial', 'failed', 'unknown', 'pending'] as const;
export const RECIPIENT_STATES = ['accepted', 'failed', 'unknown', 'pending'] as const;

export const alternateComposeKey = (key: string) => JSON.stringify([key, 'different-message']);

type DraftStorage = Pick<Storage, 'getItem' | 'setItem'>;
type StoredDraft = { key: string; savedAt: number; draft: ComposeMailDraft };
export type ComposeMailDraft = {
  to: NotifyTarget;
  people?: readonly ParentId[]; // with 'both': only these, when that isn't every parent
  body: string;
  reply?: ReplyContext;
  operationId?: string;
  receipt?: ParentMailReceipt;
  feedback?: string;
};
export type ComposeMailSender = (request: SendParentMail) => Promise<ParentMailReceipt>;

/** An unsent message, aimed at someone who can get mail now. A reply, or one already sent, stays as it is. */
export function addressed(draft: ComposeMailDraft, offered: readonly ParentId[]): ComposeMailDraft {
  if (draft.operationId || draft.reply || !offered.length) return draft;
  const fresh = { ...draft, people: undefined };
  if (draft.to === 'both' && offered.length > 1) return offered.length < PARENT_IDS.length ? { ...fresh, people: offered } : fresh;
  return offered.includes(draft.to) ? fresh : { ...fresh, to: offered[0]! };
}

export function isDeliveryStatus(value: unknown): value is MailDeliveryStatus {
  return MAIL_STATUSES.some(status => status === value);
}

export function recipientStatuses(value: unknown): ParentMailReceipt['recipients'] {
  if (!value || typeof value !== 'object') return {};
  const row = value as Record<string, unknown>;
  const statuses: ParentMailReceipt['recipients'] = {};
  for (const parent of new Set([...PARENT_IDS, ...Object.keys(row)])) {
    const status = RECIPIENT_STATES.find(candidate => candidate === row[parent]);
    if (status) statuses[parent] = status;
  }
  return statuses;
}

function activeDrafts(storage: DraftStorage, now: number): StoredDraft[] {
  const decoded: unknown = JSON.parse(storage.getItem(KEY) ?? '[]');
  if (!Array.isArray(decoded)) return [];
  return decoded.filter((row): row is StoredDraft => {
    const draft = row?.draft;
    return typeof row?.key === 'string' && Number.isFinite(row.savedAt) &&
      row.savedAt > now - RETENTION_MS && row.savedAt <= now &&
      draft && typeof draft.to === 'string' &&
      // A reply to someone since taken off the list can't be sent. A new message can still go to someone else.
      (draft.to === 'both' || isParent(draft.to) || !(draft.reply || draft.operationId)) &&
      (draft.people === undefined || Array.isArray(draft.people)) &&
      typeof draft.body === 'string' && draft.body.length <= MAX_MAIL_CHARS &&
      (draft.operationId === undefined || typeof draft.operationId === 'string') &&
      (!draft.reply || (typeof draft.reply.conversationId === 'string' && typeof draft.reply.replyToMessageId === 'string'));
  }).slice(0, MAX_DRAFTS);
}

export function loadComposeMail(storage: DraftStorage, key: string, now = Date.now()): ComposeMailDraft | undefined {
  const rows = activeDrafts(storage, now);
  storage.setItem(KEY, JSON.stringify(rows));
  return rows.find(row => row.key === key)?.draft;
}

export function saveComposeMail(
  storage: DraftStorage, key: string, draft: ComposeMailDraft | null, now = Date.now(), expectedOperation?: string,
): void {
  const rows = activeDrafts(storage, now);
  const currentOperation = rows.find(row => row.key === key)?.draft.operationId;
  if (expectedOperation && currentOperation !== expectedOperation) return;
  if (!expectedOperation && currentOperation && draft?.operationId !== currentOperation) {
    throw new Error('A previous mail operation is still saved.');
  }
  const remaining = rows.filter(row => row.key !== key);
  if (draft) remaining.unshift({ key, savedAt: now, draft });
  const submitted = remaining.filter(row => row.draft.operationId);
  if (submitted.length > MAX_DRAFTS) throw new Error('The saved mail operation limit has been reached.');
  const unsent = remaining.filter(row => !row.draft.operationId).slice(0, MAX_DRAFTS - submitted.length);
  storage.setItem(KEY, JSON.stringify([...submitted, ...unsent]));
}

function preserveDeliveryEvidence(current: ComposeMailDraft | undefined, incoming: ComposeMailDraft): ComposeMailDraft {
  if (!current || current.operationId !== incoming.operationId || !current.receipt || !incoming.receipt) return incoming;
  const previous = current.receipt;
  const next = incoming.receipt;
  if (next.status === 'accepted') return incoming;
  if ((previous.status === 'failed' || previous.status === 'partial') &&
      (next.status === 'pending' || next.status === 'unknown')) return current;
  if (previous.status === 'partial' && next.status === 'partial') {
    const recipients = { ...next.recipients };
    for (const parent of recipientsOf(incoming)) {
      const confirmed = previous.recipients[parent];
      if ((confirmed === 'accepted' || confirmed === 'failed') &&
          (recipients[parent] === 'pending' || recipients[parent] === 'unknown' || !recipients[parent])) {
        recipients[parent] = confirmed;
      }
    }
    return { ...incoming, receipt: { ...next, recipients } };
  }
  return incoming;
}

function requestFailure(error: unknown): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'functions/resource-exhausted') return 'Too many messages for now. Wait a little and check delivery again.';
  if (code === 'functions/permission-denied' || code === 'functions/unauthenticated') {
    return 'Otto could not sign in to send this. Ask a grown-up, then check delivery again.';
  }
  if (code === 'functions/invalid-argument' || code === 'functions/failed-precondition') {
    return 'Otto could not submit this message. Ask a grown-up to check the conversation.';
  }
  return 'Otto lost the connection before it could confirm this message. Check delivery before sending another.';
}

export async function submitComposeMail({
  storage, key, draft, method, send, pending, newOperation = () => crypto.randomUUID(),
}: {
  storage: DraftStorage;
  key: string;
  draft: ComposeMailDraft;
  method: MessageChannel;
  send: ComposeMailSender;
  pending: (draft: ComposeMailDraft) => void;
  newOperation?: () => string;
}): Promise<ComposeMailDraft> {
  const existing = activeDrafts(storage, Date.now()).find(row => row.key === key)?.draft;
  if (existing?.operationId && existing.operationId !== draft.operationId) {
    // A stale composer can reopen the saved attempt. It must not submit another
    // payload or automatically check the previous one.
    return existing;
  }
  const operationId = draft.operationId ?? newOperation();
  const submitted = { ...draft, operationId, feedback: undefined };
  saveComposeMail(storage, key, submitted);
  pending(submitted);
  const request: SendParentMail = {
    operationId, method, to: submitted.to, urgency: 'normal', body: submitted.body,
    ...(submitted.people && { people: submitted.people }),
    ...(submitted.reply && {
      conversationId: submitted.reply.conversationId, replyToMessageId: submitted.reply.replyToMessageId,
    }),
  };

  let finished: ComposeMailDraft;
  try {
    const response = await send(request);
    const recipients = recipientStatuses(response?.recipients);
    const accepted = response?.delivered === true && recipientsOf(draft).every(parent => recipients[parent] === 'accepted');
    const failed = response?.delivered === false && recipientsOf(draft).every(parent => recipients[parent] === 'failed');
    const status = isDeliveryStatus(response?.status) &&
      (response.status !== 'accepted' || accepted) && (response.status !== 'failed' || failed)
      ? response.status : 'unknown';
    finished = { ...submitted, receipt: { messageId: response?.messageId ?? '', status, delivered: status === 'accepted', recipients } };
  } catch (error) {
    finished = {
      ...submitted,
      receipt: { messageId: '', status: 'unknown', delivered: false, recipients: {} },
      feedback: requestFailure(error),
    };
  }
  try {
    const now = Date.now();
    const current = activeDrafts(storage, now).find(row => row.key === key)?.draft;
    finished = preserveDeliveryEvidence(current, finished);
    saveComposeMail(storage, key, finished.receipt?.status === 'accepted' ? null : finished, now, operationId);
  } catch {
    // The original operation remains available for safe reconciliation after re-opening.
  }
  return finished;
}

export function deliveryLabel(status: MailDeliveryStatus): string {
  return {
    pending: 'Waiting for email confirmation',
    accepted: 'Accepted by the email service',
    failed: 'Email service did not accept this message',
    unknown: 'Email status is unknown',
    partial: 'Email accepted for some recipients',
  }[status];
}
