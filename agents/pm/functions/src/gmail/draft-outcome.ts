import { computeEditMetrics } from '../hil/training';

export type DraftOutcome =
  | 'sent'
  | 'sent-edited'
  | 'own-reply'
  | 'not-sent'
  | 'superseded';

export type OpenStatus = 'in-inbox' | 'waiting';

export type NotSentReason =
  | 'draft-deleted'
  | 'thread-moved-on'
  | 'aged-out'
  | 'thread-gone'
  | 'dismissed';

export const SENT_AS_WRITTEN_MAX = 0.10;
export const EDITED_MAX = 0.60;

export type ReplyKind = Extract<DraftOutcome, 'sent' | 'sent-edited' | 'own-reply'>;

export function classifyReply(draftBody: string, sentBody: string): { kind: ReplyKind; editRatio: number } {
  const editRatio = Math.round(computeEditMetrics(draftBody, sentBody).editRatio * 1000) / 1000;
  const kind: ReplyKind = editRatio <= SENT_AS_WRITTEN_MAX ? 'sent' : editRatio <= EDITED_MAX ? 'sent-edited' : 'own-reply';
  return { kind, editRatio };
}

export function sentToClient(draftToEmail: string, toEmails: readonly string[], ccEmails: readonly string[] = []): boolean {
  const client = draftToEmail.trim().toLowerCase();
  return !!client && [...toEmails, ...ccEmails].some(address => address.trim().toLowerCase() === client);
}

export interface ClientReply { messageId: string; atMs: number; kind: ReplyKind; editRatio: number }

export interface DraftFacts {
  thread: {
    inInbox:        boolean;
    lastInboundMs:  number | null;
    lastOutboundMs: number | null;
    messageCount:   number;
  } | null;
  draftExists: boolean | null;
  replies: ClientReply[];
  newerDraft: boolean;
}

export type OutcomeDecision =
  | { closed: true;  outcome: DraftOutcome; reason?: NotSentReason; reply?: ClientReply }
  | { closed: false; status: OpenStatus };

export function decideOutcome(args: {
  createdAtMs: number; facts: DraftFacts; nowMs: number; staleDays: number; releasedAtMs?: number;
}): OutcomeDecision {
  const { createdAtMs, facts, nowMs, staleDays } = args;
  const idleSinceMs = Math.max(createdAtMs, args.releasedAtMs ?? 0);
  if (facts.replies.length) {
    const reply = [...facts.replies].sort((a, b) => a.editRatio - b.editRatio || a.atMs - b.atMs)[0];
    return { closed: true, outcome: reply.kind, reply };
  }
  if (!facts.thread) return { closed: true, outcome: 'not-sent', reason: 'thread-gone' };
  if (facts.newerDraft) return { closed: true, outcome: 'superseded' };
  if (facts.draftExists === false) return { closed: true, outcome: 'not-sent', reason: 'draft-deleted' };
  if (facts.thread.inInbox) return { closed: false, status: 'in-inbox' };
  if ((facts.thread.lastInboundMs ?? 0) > createdAtMs) return { closed: true, outcome: 'not-sent', reason: 'thread-moved-on' };
  if (nowMs - idleSinceMs > staleDays * 86_400_000) return { closed: true, outcome: 'not-sent', reason: 'aged-out' };
  return { closed: false, status: 'waiting' };
}

export const draftWasUsed = (outcome: DraftOutcome): boolean => outcome === 'sent' || outcome === 'sent-edited';
