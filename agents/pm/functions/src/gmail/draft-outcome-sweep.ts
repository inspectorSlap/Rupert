import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { getConfig } from '../firestore/config';
import type { DraftFacets, EmailDraftDoc } from '../firestore/db';
import { GMAIL_USER } from '../config';
import { getGmailApi } from './auth';
import { fetchEmailByMessageId } from './reader';
import { bareTaskId, SWEEP_STATUS } from './pipeline-view';
import {
  classifyReply, decideOutcome, sentToClient,
  type ClientReply, type DraftFacts, type DraftOutcome, type NotSentReason, type OpenStatus,
} from './draft-outcome';

const DRAFTS = 'emailDrafts';
export const BACKFILL_PER_SWEEP = 40;
const BACKFILL_SCAN = 500;

type Draft = EmailDraftDoc & { id: string };

interface ThreadMessage {
  id: string; atMs: number; labels: string[]; fromEmail: string;
  toEmails: string[]; ccEmails: string[]; rupertSent: boolean;
}

const addressOf = (raw: string): string => (raw.match(/<([^>]+)>/)?.[1] ?? raw).trim().toLowerCase();
const addressesOf = (raw: string): string[] => raw ? raw.split(',').map(addressOf).filter(Boolean) : [];
const notFound = (err: any): boolean => err?.code === 404 || err?.status === 404 || err?.response?.status === 404;
const millis = (value: any): number => typeof value?.toMillis === 'function' ? value.toMillis() : Date.parse(value ?? '') || 0;

async function readThread(threadId: string): Promise<ThreadMessage[] | null> {
  try {
    const thread = await getGmailApi().users.threads.get({
      userId: GMAIL_USER, id: threadId, format: 'metadata',
      metadataHeaders: ['From', 'To', 'Cc', 'X-Rupert-Author'],
    });
    return (thread.data.messages ?? []).flatMap(message => {
      if (!message.id) return [];
      const header = (name: string): string =>
        message.payload?.headers?.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
      return [{
        id: message.id, atMs: Number(message.internalDate ?? 0), labels: message.labelIds ?? [],
        fromEmail: addressOf(header('From')), toEmails: addressesOf(header('To')), ccEmails: addressesOf(header('Cc')),
        rupertSent: !!header('X-Rupert-Author'),
      }];
    }).sort((a, b) => a.atMs - b.atMs);
  } catch (err: any) {
    if (notFound(err)) return null;
    throw err;
  }
}

async function draftExists(draftId: string): Promise<boolean | null> {
  if (!draftId) return null;
  try {
    await getGmailApi().users.drafts.get({ userId: GMAIL_USER, id: draftId, format: 'minimal' });
    return true;
  } catch (err: any) {
    return notFound(err) ? false : null;
  }
}

export async function gatherFacts(
  draft: Draft, messages: ThreadMessage[] | null, newerDraft: boolean,
  bodyOf: (messageId: string) => Promise<string>, checkDraft = true,
): Promise<DraftFacts> {
  if (!messages) return { thread: null, draftExists: null, replies: [], newerDraft };
  const createdAtMs = millis(draft.createdAt);
  const me = GMAIL_USER.toLowerCase();
  const real = messages.filter(m => !m.labels.includes('DRAFT'));
  const outbound = real.filter(m => m.fromEmail === me && m.labels.includes('SENT'));
  const inbound = real.filter(m => m.fromEmail !== me);
  const replies: ClientReply[] = [];
  for (const m of outbound) {
    if (m.atMs <= createdAtMs || m.rupertSent || !sentToClient(draft.toEmail, m.toEmails, m.ccEmails)) continue;
    const sentBody = await bodyOf(m.id);
    if (!draft.body || !sentBody) { replies.push({ messageId: m.id, atMs: m.atMs, kind: 'own-reply', editRatio: 1 }); continue; }
    replies.push({ messageId: m.id, atMs: m.atMs, ...classifyReply(draft.body, sentBody) });
  }
  return {
    thread: {
      inInbox: real.some(m => m.labels.includes('INBOX')) && real.some(m => m.labels.includes('UNREAD')),
      lastInboundMs: inbound.length ? inbound[inbound.length - 1].atMs : null,
      lastOutboundMs: outbound.length ? outbound[outbound.length - 1].atMs : null,
      messageCount: real.length,
    },
    draftExists: replies.length || !checkDraft ? null : await draftExists(draft.draftId),
    replies, newerDraft,
  };
}

async function readFacets(draft: Draft): Promise<DraftFacets> {
  const taskId = bareTaskId(draft.taskId);
  const task = taskId ? (await db.collection('clickupTasks').doc(taskId).get()).data() : undefined;
  let classification = task?.classificationId
    ? (await db.collection('classifications').doc(task.classificationId).get()).data() : undefined;
  if (!classification && draft.threadId) {
    const byThread = await db.collection('classifications').where('threadId', '==', draft.threadId).limit(1).get();
    classification = byThread.docs[0]?.data();
  }
  return {
    brandId: draft.brandId ?? classification?.brand ?? null,
    clientEmail: (draft.toEmail ?? '').toLowerCase(),
    clientDomain: (draft.toEmail ?? '').toLowerCase().split('@')[1] ?? '',
    listId: task?.listId ?? null, listName: task?.listName ?? null, listKey: task?.listKey ?? null,
    urgencyTier: task?.urgencyTier ?? classification?.urgencyTier ?? null,
    suggestedMode: task?.suggestedMode ?? classification?.suggested_mode ?? null,
    classifiedAction: classification?.action ?? null,
  };
}

async function correctPairBrand(draftDocId: string, brandId: string | null): Promise<void> {
  if (!brandId) return;
  const pairs = await db.collection('hilTrainingPairs').where('draftDocId', '==', draftDocId).get();
  await Promise.all(pairs.docs.filter(doc => doc.get('brandId') !== brandId)
    .map(doc => doc.ref.update({ brandId, brandCorrectedFrom: doc.get('brandId') ?? null })));
}

const iso = (ms: number | null): string | null => ms ? new Date(ms).toISOString() : null;

export interface DraftSweepResult {
  ok: boolean; skipped?: boolean; error: string | null;
  checked: number; closed: number; backfilled: number; failed: number;
  open: Record<OpenStatus, number>; outcomes: Partial<Record<DraftOutcome, number>>;
}

export async function runDraftOutcomeSweep(now = new Date()): Promise<DraftSweepResult> {
  const result: DraftSweepResult = {
    ok: true, error: null, checked: 0, closed: 0, backfilled: 0, failed: 0,
    open: { 'in-inbox': 0, waiting: 0 }, outcomes: {},
  };
  const cfg = await getConfig();
  if (cfg.pipelineSweepEnabled === false) return { ...result, skipped: true };

  try {
    const [openSnap, closedSnap] = await Promise.all([
      db.collection(DRAFTS).where('dismissed', '==', false).get(),
      db.collection(DRAFTS).where('dismissed', '==', true).orderBy('createdAt', 'desc').limit(BACKFILL_SCAN).get(),
    ]);
    const asDraft = (doc: FirebaseFirestore.QueryDocumentSnapshot): Draft => ({ id: doc.id, ...(doc.data() as EmailDraftDoc) });
    const open = openSnap.docs.map(asDraft);
    const closed = closedSnap.docs.map(asDraft);
    const manual = (d: Draft) => (d.delivery ?? 'draft') === 'draft' && !d.autoSent;
    const backfill = closed.filter(d => !d.outcome && manual(d)).slice(0, BACKFILL_PER_SWEEP);
    const work = [...open.filter(manual), ...backfill];

    const latestByThread = new Map<string, number>();
    for (const d of [...open, ...closed]) {
      if (d.threadId) latestByThread.set(d.threadId, Math.max(latestByThread.get(d.threadId) ?? 0, millis(d.createdAt)));
    }

    const threads = new Map<string, Promise<ThreadMessage[] | null>>();
    const bodies = new Map<string, Promise<string>>();
    const threadOf = (id: string) => threads.get(id) ?? threads.set(id, readThread(id)).get(id)!;
    const bodyOf = (id: string) => bodies.get(id) ??
      bodies.set(id, fetchEmailByMessageId(id, false).then(email => email?.body ?? '').catch(() => '')).get(id)!;

    for (const draft of work) {
      result.checked++;
      try {
        const createdAtMs = millis(draft.createdAt);
        const wasClosed = draft.dismissed === true;
        const messages = draft.threadId ? await threadOf(draft.threadId) : null;
        const newerDraft = !!draft.threadId && (latestByThread.get(draft.threadId) ?? 0) > createdAtMs;
        const facts = await gatherFacts(draft, messages, newerDraft, bodyOf, !wasClosed);
        const inInbox = facts.thread?.inInbox === true;
        const released = draft.held === true && !inInbox;
        const releasedAtMs = released ? now.getTime() : millis(draft.releasedAt);
        const decision = decideOutcome({ createdAtMs, facts, nowMs: now.getTime(), staleDays: cfg.pipelineStaleDays, releasedAtMs });
        const facets = draft.facets ?? await readFacets(draft);
        const thread = facts.thread && {
          inInbox: facts.thread.inInbox, messageCount: facts.thread.messageCount,
          lastInboundAt: iso(facts.thread.lastInboundMs), lastOutboundAt: iso(facts.thread.lastOutboundMs),
        };
        const base = {
          thread, lastCheckedAt: admin.firestore.Timestamp.fromMillis(now.getTime()),
          ...(draft.facets ? {} : { facets }),
          ...(inInbox && !draft.held ? { held: true } : {}),
          ...(released ? { held: false, releasedAt: admin.firestore.Timestamp.fromMillis(now.getTime()) } : {}),
        };
        if (!draft.facets) await correctPairBrand(draft.id, facets.brandId);

        const outcome: { outcome: DraftOutcome; reason?: NotSentReason; reply?: ClientReply } | null =
          wasClosed ? (decision.closed && decision.reply ? decision : { outcome: 'not-sent', reason: 'dismissed' })
            : decision.closed ? decision
              : null;

        if (!outcome) {
          const status = (decision as { status: OpenStatus }).status;
          result.open[status]++;
          const unchanged = draft.pipelineStatus === status && !!draft.facets && !released && !!draft.held === inInbox &&
            draft.thread?.messageCount === thread?.messageCount && draft.thread?.inInbox === thread?.inInbox;
          if (!unchanged) await db.collection(DRAFTS).doc(draft.id).update({ ...base, pipelineStatus: status });
          continue;
        }

        const outcomeAtMs = outcome.reply?.atMs ?? (wasClosed ? millis((draft as any).cancelledAt) || now.getTime() : now.getTime());
        await db.collection(DRAFTS).doc(draft.id).update({
          ...base,
          outcome: outcome.outcome,
          outcomeReason: outcome.reason ?? null,
          outcomeAt: admin.firestore.Timestamp.fromMillis(outcomeAtMs),
          outcomeBy: 'sweep',
          replyMessageId: outcome.reply?.messageId ?? null,
          editRatio: outcome.reply?.editRatio ?? null,
          hoursToOutcome: Math.round((outcomeAtMs - createdAtMs) / 360_000) / 10,
          pipelineStatus: admin.firestore.FieldValue.delete(),
          dismissed: true,
        });
        result.outcomes[outcome.outcome] = (result.outcomes[outcome.outcome] ?? 0) + 1;
        if (wasClosed) result.backfilled++; else result.closed++;
      } catch (err: any) {
        result.failed++;
        logger.warn('draft outcomes: could not check a draft', { draftDocId: draft.id, err: err?.message });
      }
    }
    await db.collection(SWEEP_STATUS.collection).doc(SWEEP_STATUS.doc).set({
      at: admin.firestore.Timestamp.fromMillis(now.getTime()),
      checked: result.checked, closed: result.closed, failed: result.failed, open: result.open,
    }).catch(err => logger.warn('draft outcomes: could not record the sweep', { err: err?.message }));
    logger.info('draft outcomes: sweep complete', { ...result });
    return result;
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 200);
    logger.error('draft outcomes: sweep failed', { error });
    return { ...result, ok: false, error };
  }
}
