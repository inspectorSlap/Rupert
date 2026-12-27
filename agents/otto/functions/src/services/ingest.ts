import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, type ParentId } from '../lib/types';
import { beforeDeadline, INBOX_RAW_MAX_BYTES, INBOX_UID_WINDOW, MailParseTimeout, parseInboxMessage, readInboxSender, type InboxMetadata, type InboxSession, type InboundEmail } from '../lib/inbox';
import { MailVerificationUnavailable, type ParentVerification, type UnverifiedReason } from '../lib/mail-auth';
import { storedMessageParticipants } from '../lib/parents';

const MAIL_BATCH = 20;
const POLL_RAW_BYTES = 20 * 1024 * 1024;
const RETRY_BATCH = 5;
const RETRY_DELAY_MS = 2 * 60_000;
const RETRY_DELAY_CAP_MS = 60 * 60_000;
/** Failed tries of one message (backing off 2, 4, 8… minutes, capped at an hour) before it is quarantined. */
export const INBOX_MAX_ATTEMPTS = 8;
/** A new cursor (first run, or Gmail reset UIDVALIDITY) starts this many UIDs back, not at UID 1. */
export const INBOX_START_WINDOW = 20;
type Outcome = 'displayed' | 'already-displayed' | 'oversized' | 'malformed' | 'empty-body'
  | 'unknown-sender' | 'unverified-sender' | 'foreign-or-ambiguous-thread' | 'quarantined';
type Disposition = Outcome | 'replayed';

interface PollDependencies {
  /** Whose address this is: none for a stranger, several when they share it. */
  resolveParents: (email: string) => ParentId[];
  verifyParent: (raw: Buffer, email: string) => Promise<ParentVerification | boolean>;
  parse?: typeof parseInboxMessage;
  readSender?: typeof readInboxSender;
}

/** A message from a parent's address that was not accepted, or one given up on: the poller logs each. */
export interface InboxIncident {
  uid: number;
  /** Whose address it came from: "dad", or "dad or mom" when they share it. */
  parent?: string;
  outcome: 'unverified-sender' | 'quarantined';
  reason: string;
}

export interface InboxPollResult {
  scanned: number;
  displayed: number;
  skipped: number;
  deferred: number;
  budgetDeferred: number;
  throughUid: number;
  incidents: InboxIncident[];
}

function identity(parts: (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function cursorRef(db: Firestore, account: string, validity: string) {
  return db.collection('mailInbox').doc(identity([account.trim().toLowerCase(), 'INBOX', validity]));
}

function legacyId(messageId: string): string | null {
  const safe = messageId.replace(/[^A-Za-z0-9]/g, '').slice(0, 80);
  return safe ? `email-${safe}` : null;
}

function watermark(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('invalid mail inbox cursor');
  }
  return value;
}

type Candidate = { outcome: Exclude<Outcome, 'displayed' | 'already-displayed' | 'foreign-or-ambiguous-thread'>; reason?: string; parent?: string }
  | { email: InboundEmail; from: ParentId[]; body: string };

function failureKind(error: unknown): string {
  if (error instanceof MailParseTimeout) return 'parse-timeout';
  if (error instanceof MailVerificationUnavailable) return 'verification-unavailable';
  return 'error';
}

async function classifyMessage(
  session: InboxSession, msg: InboxMetadata, deps: PollDependencies,
): Promise<Candidate> {
  const raw = await session.source(msg);
  if (raw === 'oversized') return { outcome: 'oversized' };
  let sender: string;
  try {
    sender = await (deps.readSender ?? readInboxSender)(raw, session.signal);
  } catch (error) {
    session.signal.throwIfAborted();
    if (error instanceof MailParseTimeout) throw error;
    return { outcome: 'malformed' };
  }
  const from = deps.resolveParents(sender);
  const parent = from.join(' or ');
  if (!from.length) return { outcome: 'unknown-sender' };
  const verdict = await deps.verifyParent(raw, sender);
  const verification: ParentVerification = typeof verdict === 'boolean'
    ? (verdict ? { verified: true } : { verified: false, reason: 'signature' as UnverifiedReason }) : verdict;
  if (!verification.verified) return { outcome: 'unverified-sender', reason: verification.reason, parent };

  let email: InboundEmail;
  try {
    email = await (deps.parse ?? parseInboxMessage)(raw, session.signal);
  } catch (error) {
    session.signal.throwIfAborted();
    // Out of time is not malformed: let the retry queue take it.
    if (error instanceof MailParseTimeout) throw error;
    return { outcome: 'malformed' };
  }
  if (email.fromEmail !== sender) return { outcome: 'unverified-sender', reason: 'from', parent };
  const body = email.text.trim().slice(0, 2000);
  if (!body) return { outcome: 'empty-body' };
  return { email, from, body };
}

async function persistMessage(
  db: Firestore,
  cursor: ReturnType<typeof cursorRef>,
  meta: InboxMetadata,
  candidate: Candidate,
  now: Date,
): Promise<Disposition> {
  const id = identity([cursor.id, meta.uid]);
  const receipt = cursor.collection('receipts').doc(id);
  const messages = db.collection(COLLECTIONS.messages);
  const docId = `email-${id}`;
  return db.runTransaction(async tx => {
    if ((await tx.get(receipt)).exists) return 'replayed';
    function finish(outcome: Outcome, reason?: string): Outcome {
      tx.create(receipt, { uid: meta.uid, outcome, recordedAt: now, ...(reason ? { reason } : {}) });
      return outcome;
    }
    if ('outcome' in candidate) return finish(candidate.outcome, candidate.reason);

    const { email, from, body } = candidate;
    // Migration only: Seen plus exact legacy sender, RFC ID, and body matches a displayed row.
    // Never dedup new deliveries by Message-ID or overwrite a legacy message.
    const oldId = meta.seen && email.messageId ? legacyId(email.messageId) : null;
    if (oldId) {
      const legacy = (await tx.get(messages.doc(oldId))).data();
      if (legacy?.source === 'email' && legacy.emailMessageId === email.messageId && from.includes(legacy.from)
        && legacy.body === body) return finish('already-displayed');
    }

    let conversationId = docId;
    let writers = from;
    let participants = from;
    let inReplyTo: string | null = null;
    if (email.inReplyTo) {
      const threadMatch = await tx.get(messages.where('emailMessageId', '==', email.inReplyTo).limit(2));
      if (threadMatch.size > 1) return finish('foreign-or-ambiguous-thread');
      if (!threadMatch.empty) {
        const prior = threadMatch.docs[0];
        const data = prior.data();
        const intended = storedMessageParticipants(data);
        // A shared address answers for whoever the message was to.
        writers = from.filter(id => intended.includes(id) && data.recipientStatuses?.[id] !== 'failed');
        if (!writers.length) {
          return finish('foreign-or-ambiguous-thread');
        }
        conversationId = (typeof data.conversationId === 'string' && data.conversationId) || prior.id;
        participants = intended;
        inReplyTo = email.inReplyTo;
      }
    }
    tx.create(messages.doc(docId), {
      from: writers[0],
      ...(writers.length > 1 ? { fromAny: writers } : {}),
      to: null,
      participants,
      type: 'text',
      channel: 'normal',
      urgency: null,
      method: 'email',
      body,
      subject: email.subject.slice(0, 200),
      source: 'email',
      conversationId,
      inReplyTo,
      emailMessageId: email.messageId,
      createdAt: email.date && email.date <= now ? email.date : now,
      deliveredAt: now,
      ackedAt: null,
      ackedBy: null,
    });
    return finish('displayed');
  });
}

export async function ingestInboxCore(
  db: Firestore, account: string, session: InboxSession, deps: PollDependencies, now: Date,
): Promise<InboxPollResult> {
  const cursor = cursorRef(db, account, session.uidValidity);
  // A new cursor starts just behind the mailbox's newest UID, not at UID 1: the first poll on a new
  // deploy (or after Gmail resets UIDVALIDITY) reads recent mail only, never the mailbox's history.
  // The start point is saved before any message is processed, so a poll that fails to save its progress
  // can't recompute it from a newer top and slide past mail it never read.
  const initial = await beforeDeadline(session.signal, () => db.runTransaction(async tx => {
    const existing = await tx.get(cursor);
    if (existing.exists) return watermark(existing.data()?.throughUid);
    const start = Math.max(0, session.lastAvailableUid - INBOX_START_WINDOW);
    tx.create(cursor, { uidValidity: session.uidValidity, throughUid: start, updatedAt: now });
    return start;
  }));
  const end = Math.min(initial + INBOX_UID_WINDOW, session.lastAvailableUid);
  const result: InboxPollResult = {
    scanned: 0, displayed: 0, skipped: 0, deferred: 0, budgetDeferred: 0, throughUid: initial, incidents: [],
  };
  const retryQueue = cursor.collection('pending');
  let remainingRawBytes = POLL_RAW_BYTES;
  async function processMessage(msg: InboxMetadata): Promise<boolean> {
    session.signal.throwIfAborted();
    result.scanned++;
    const id = identity([cursor.id, msg.uid]);
    const retryRef = retryQueue.doc(id);
    try {
      const receipt = cursor.collection('receipts').doc(id);
      if (!(await beforeDeadline(session.signal, () => receipt.get())).exists) {
        // Reserve the BODY.PEEK partial length, including its one-byte oversize sentinel.
        const plannedBytes = msg.size > INBOX_RAW_MAX_BYTES ? 0 : msg.size + 1;
        if (plannedBytes > remainingRawBytes) {
          result.budgetDeferred++;
          return false;
        }
        remainingRawBytes -= plannedBytes;
        const candidate = await beforeDeadline(session.signal, () => classifyMessage(session, msg, deps));
        const disposition = await beforeDeadline(session.signal, () => persistMessage(db, cursor, msg, candidate, now));
        if (disposition === 'displayed') result.displayed++;
        else if (disposition !== 'replayed') result.skipped++;
        if (disposition === 'unverified-sender' && 'outcome' in candidate) {
          result.incidents.push({ uid: msg.uid, parent: candidate.parent, outcome: 'unverified-sender', reason: candidate.reason ?? 'unknown' });
        }
      }
      if (!msg.seen) await session.acknowledge(msg.uid);
      await beforeDeadline(session.signal, () => retryRef.delete());
      return true;
    } catch (error) {
      session.signal.throwIfAborted();
      result.deferred++;
      const kind = failureKind(error);
      try {
        const prior = (await beforeDeadline(session.signal, () => retryRef.get())).data()?.attempts;
        const attempts = (typeof prior === 'number' && Number.isSafeInteger(prior) && prior > 0 ? prior : 0) + 1;
        if (attempts >= INBOX_MAX_ATTEMPTS) {
          // Given up: a logged, durable outcome instead of a retry that never ends.
          await beforeDeadline(session.signal, () => persistMessage(db, cursor, msg, { outcome: 'quarantined', reason: kind }, now));
          result.incidents.push({ uid: msg.uid, outcome: 'quarantined', reason: `${kind} after ${attempts} tries` });
          if (!msg.seen) await session.acknowledge(msg.uid);
          await beforeDeadline(session.signal, () => retryRef.delete());
          return true;
        }
        const delay = Math.min(RETRY_DELAY_CAP_MS, RETRY_DELAY_MS * 2 ** (attempts - 1));
        await beforeDeadline(session.signal, () => retryRef.set({
          uid: msg.uid, attempts, lastFailure: kind, retryAfter: new Date(now.getTime() + delay),
        }));
        return true; // the message is represented durably and eligible for future retry
      } catch {
        session.signal.throwIfAborted();
        return false; // a later UID cannot make the cursor cross an unrecorded failure
      }
    }
  }

  const retries = await beforeDeadline(session.signal, () => retryQueue
    .where('retryAfter', '<=', now).orderBy('retryAfter').limit(RETRY_BATCH).get());
  const attempted = new Map<number, boolean>();
  for (const retry of retries.docs) {
    const uid = watermark(retry.data().uid);
    if (!uid || uid > session.lastAvailableUid) continue;
    const [msg] = await session.scan(uid, uid);
    if (msg) attempted.set(uid, await processMessage(msg));
    else await beforeDeadline(session.signal, () => retry.ref.delete()); // provider expunged it
  }

  const pending = end > initial ? await session.scan(initial + 1, end) : [];
  let blocked = false;
  for (const msg of pending.slice(0, MAIL_BATCH)) {
    if (!blocked) result.throughUid = msg.uid - 1;
    if (!(attempted.get(msg.uid) ?? await processMessage(msg))) blocked = true;
    if (!blocked) result.throughUid = msg.uid;
  }
  if (!blocked && end > initial && pending.length <= MAIL_BATCH) result.throughUid = end;
  if (result.throughUid > initial) {
    await beforeDeadline(session.signal, () => db.runTransaction(async tx => {
      const stored = watermark((await tx.get(cursor)).data()?.throughUid);
      if (result.throughUid > stored) {
        tx.set(cursor, { uidValidity: session.uidValidity, throughUid: result.throughUid, updatedAt: now });
      }
    }));
  }
  return result;
}
