import { db, admin } from '../firestore/admin';
import type { DraftFacets, EmailDraftDoc } from '../firestore/db';
import type { DraftOutcome } from './draft-outcome';
import { op } from '../profile/settings';

type Draft = EmailDraftDoc & { id: string };

export type PipelineEventType =
  | 'email-in' | 'ticket-created' | 'ticket-closed' | 'draft' | 'client-replied'
  | DraftOutcome;

export interface PipelineEvent { at: string; type: PipelineEventType; label: string; detail?: string }

export type TicketState = 'in-inbox' | 'unchecked' | 'waiting' | 'closed';

export interface PipelineTicket {
  key: string; taskId: string | null; taskName: string; taskUrl: string | null;
  status: string | null; listName: string | null; brandId: string | null;
  clientEmail: string; clientName: string;
  state: TicketState; lastActivityAt: string;
  openDrafts: { id: string; type: string; draftUrl: string | null; createdAt: string }[];
  events: PipelineEvent[];
}

export interface TaskRow {
  taskId: string; taskName?: string; taskUrl?: string; status?: string; listName?: string;
  dateCreated?: number | string | null; dateClosed?: number | string | null;
}
export interface EmailRow { threadId: string; taskId: string | null; subject: string; fromEmail: string; atMs: number }

const TASK_URL = /^https?:\/\/app\.clickup\.com\/t\//;
export const bareTaskId = (taskId: string | null | undefined): string => (taskId ?? '').replace(TASK_URL, '');
const millis = (value: any): number =>
  typeof value?.toMillis === 'function' ? value.toMillis()
    : typeof value === 'number' ? value
      : /^\d+$/.test(String(value ?? '')) ? Number(value) : Date.parse(value ?? '') || 0;
const iso = (ms: number): string => new Date(ms).toISOString();

const DRAFT_TYPE: Record<string, string> = { receipt_ack: 'receipt', meeting_booked: 'meeting', meeting_offer: 'meeting offer' };
export const draftTypeOf = (draft: Pick<EmailDraftDoc, 'triggerStatus'>): string =>
  DRAFT_TYPE[draft.triggerStatus] ?? (draft.triggerStatus || 'unknown');

const OUTCOME_LABEL: Record<DraftOutcome, string> = {
  'sent': 'Sent as written', 'sent-edited': 'Sent with edits', 'own-reply': `${op.name} wrote ${op.his} own`,
  'not-sent': 'Not sent', 'superseded': 'Replaced by a later draft',
};
const REASON_LABEL: Record<string, string> = {
  'draft-deleted': 'draft deleted', 'thread-moved-on': 'client wrote again', 'aged-out': 'read, no reply',
  'thread-gone': 'thread no longer in Gmail', 'dismissed': 'closed without a reply',
};

function draftEvents(draft: Draft): PipelineEvent[] {
  const type = draftTypeOf(draft);
  const events: PipelineEvent[] = [{ at: iso(millis(draft.createdAt)), type: 'draft', label: `Draft: ${type}`, detail: draft.subject }];
  if (draft.outcome) {
    const detail = draft.outcome === 'sent-edited' && draft.editRatio != null ? `${Math.round(draft.editRatio * 100)}% changed`
      : draft.outcome === 'not-sent' ? REASON_LABEL[draft.outcomeReason ?? ''] ?? undefined
        : undefined;
    events.push({ at: iso(millis(draft.outcomeAt) || millis(draft.createdAt)), type: draft.outcome, label: OUTCOME_LABEL[draft.outcome], ...(detail ? { detail } : {}) });
  }
  return events;
}

/** The ticket a draft belongs to. A meeting's draft carries the meeting's id, so it goes by the ticket of its email thread. */
function ticketOf(draft: Draft, tasks: Map<string, TaskRow>, threadTicket: Map<string, string>): string {
  const taskId = bareTaskId(draft.taskId);
  return tasks.has(taskId) || !draft.triggerStatus?.startsWith('meeting_') ? taskId : threadTicket.get(draft.threadId ?? '') ?? taskId;
}

export function buildTickets(args: { drafts: Draft[]; tasks: Map<string, TaskRow>; emails: EmailRow[] }): PipelineTicket[] {
  const threadTicket = new Map(args.emails.filter(e => e.threadId && e.taskId).sort((a, b) => a.atMs - b.atMs).map(e => [e.threadId, bareTaskId(e.taskId)]));
  const groups = new Map<string, Draft[]>();
  for (const draft of args.drafts) {
    const key = ticketOf(draft, args.tasks, threadTicket) || `thread:${draft.threadId}`;
    groups.set(key, [...(groups.get(key) ?? []), draft]);
  }
  const tickets: PipelineTicket[] = [];
  for (const [key, drafts] of groups) {
    drafts.sort((a, b) => millis(a.createdAt) - millis(b.createdAt));
    const taskId = key.startsWith('thread:') ? null : key;
    const task = taskId ? args.tasks.get(taskId) : undefined;
    const threadIds = new Set(drafts.map(d => d.threadId).filter(Boolean));
    const events: PipelineEvent[] = [];
    for (const email of args.emails) {
      if ((taskId && bareTaskId(email.taskId) === taskId) || threadIds.has(email.threadId)) {
        events.push({ at: iso(email.atMs), type: 'email-in', label: 'Client email', detail: email.subject });
      }
    }
    if (millis(task?.dateCreated)) events.push({ at: iso(millis(task?.dateCreated)), type: 'ticket-created', label: 'Ticket created' });
    if (millis(task?.dateClosed)) events.push({ at: iso(millis(task?.dateClosed)), type: 'ticket-closed', label: 'Ticket closed', detail: task?.status });
    for (const draft of drafts) events.push(...draftEvents(draft));
    const lastDraftMs = millis(drafts[drafts.length - 1].createdAt);
    const lastInboundMs = Math.max(0, ...drafts.map(d => millis(d.thread?.lastInboundAt)));
    if (lastInboundMs > lastDraftMs && !events.some(e => e.type === 'email-in' && Math.abs(millis(e.at) - lastInboundMs) < 120_000)) {
      events.push({ at: iso(lastInboundMs), type: 'client-replied', label: 'Client wrote again' });
    }
    events.sort((a, b) => a.at.localeCompare(b.at));

    const open = drafts.filter(d => !d.dismissed);
    const state: TicketState = !open.length ? 'closed'
      : open.some(d => d.pipelineStatus === 'in-inbox') ? 'in-inbox'
        : open.every(d => !d.pipelineStatus) ? 'unchecked' : 'waiting';
    const newest = drafts[drafts.length - 1];
    tickets.push({
      key, taskId,
      taskName: task?.taskName ?? newest.taskName ?? newest.subject ?? '',
      taskUrl: task?.taskUrl ?? newest.taskUrl ?? null,
      status: task?.status ?? null,
      listName: task?.listName ?? newest.facets?.listName ?? null,
      brandId: newest.facets?.brandId ?? newest.brandId ?? null,
      clientEmail: newest.toEmail ?? '', clientName: (newest.toName ?? '').replace(/\s*<[^>]*>/, ''),
      state, lastActivityAt: events[events.length - 1]?.at ?? iso(lastDraftMs),
      openDrafts: open.map(d => ({ id: d.id, type: draftTypeOf(d), draftUrl: d.draftUrl || null, createdAt: iso(millis(d.createdAt)) })),
      events,
    });
  }
  const rank: Record<TicketState, number> = { 'in-inbox': 0, unchecked: 1, waiting: 2, closed: 3 };
  return tickets.sort((a, b) => rank[a.state] - rank[b.state] || b.lastActivityAt.localeCompare(a.lastActivityAt));
}

export interface OutcomeRow {
  key: string; total: number; open: number;
  sent: number; sentEdited: number; ownReply: number; notSent: number; superseded: number; unlabeled: number;
  usedRate: number | null;
}
export type StatDimension = 'draftType' | 'client' | 'clientDomain' | 'list' | 'brand' | 'urgency';

const dimensionKey: Record<StatDimension, (draft: Draft, facets: Partial<DraftFacets>) => string | null | undefined> = {
  draftType:    draft => draftTypeOf(draft),
  client:       (draft, f) => f.clientEmail || draft.toEmail?.toLowerCase(),
  clientDomain: (draft, f) => f.clientDomain || draft.toEmail?.toLowerCase().split('@')[1],
  list:         (_d, f) => f.listName,
  brand:        (draft, f) => f.brandId ?? draft.brandId,
  urgency:      (_d, f) => f.urgencyTier,
};

export function outcomeStats(drafts: Draft[]): { overall: OutcomeRow; by: Record<StatDimension, OutcomeRow[]> } {
  const empty = (key: string): OutcomeRow =>
    ({ key, total: 0, open: 0, sent: 0, sentEdited: 0, ownReply: 0, notSent: 0, superseded: 0, unlabeled: 0, usedRate: null });
  const add = (row: OutcomeRow, draft: Draft) => {
    row.total++;
    if (!draft.dismissed) row.open++;
    else if (draft.outcome === 'sent') row.sent++;
    else if (draft.outcome === 'sent-edited') row.sentEdited++;
    else if (draft.outcome === 'own-reply') row.ownReply++;
    else if (draft.outcome === 'not-sent') row.notSent++;
    else if (draft.outcome === 'superseded') row.superseded++;
    else row.unlabeled++;
  };
  const finish = (row: OutcomeRow): OutcomeRow => {
    const decided = row.sent + row.sentEdited + row.ownReply + row.notSent;
    return { ...row, usedRate: decided ? Math.round(((row.sent + row.sentEdited) / decided) * 1000) / 1000 : null };
  };
  const overall = empty('all');
  const groups = Object.fromEntries(Object.keys(dimensionKey).map(d => [d, new Map<string, OutcomeRow>()])) as Record<StatDimension, Map<string, OutcomeRow>>;
  for (const draft of drafts) {
    add(overall, draft);
    for (const dimension of Object.keys(dimensionKey) as StatDimension[]) {
      const key = dimensionKey[dimension](draft, draft.facets ?? {}) || 'unknown';
      const rows = groups[dimension];
      if (!rows.has(key)) rows.set(key, empty(key));
      add(rows.get(key)!, draft);
    }
  }
  const by = Object.fromEntries((Object.keys(groups) as StatDimension[]).map(d =>
    [d, [...groups[d].values()].map(finish).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))])) as Record<StatDimension, OutcomeRow[]>;
  return { overall: finish(overall), by };
}

const HISTORY = 600;
export const SWEEP_STATUS = { collection: 'systemHealth', doc: 'pipeline-sweep' } as const;

export const CLOSED_TICKET_DAYS = 30;
const EMAIL_WINDOW_DAYS = 60;
const AUTOMATIC = new Set(['scheduled', 'sending', 'held', 'sent', 'failed', 'uncertain']);

export async function loadPipelineView(now = new Date()): Promise<{
  tickets: PipelineTicket[]; stats: ReturnType<typeof outcomeStats>;
  counts: Record<TicketState, number>; lastSweepAt: string | null;
}> {
  const snap = await db.collection('emailDrafts').orderBy('createdAt', 'desc').limit(HISTORY).get();
  const drafts = snap.docs.map(doc => ({ id: doc.id, ...(doc.data() as EmailDraftDoc) }))
    .filter(d => !d.autoSent && !AUTOMATIC.has(d.delivery ?? 'draft'));
  const cutoff = now.getTime() - CLOSED_TICKET_DAYS * 86_400_000;
  const openKeys = new Set(drafts.filter(d => !d.dismissed).map(d => bareTaskId(d.taskId) || `thread:${d.threadId}`));
  const shown = drafts.filter(d => openKeys.has(bareTaskId(d.taskId) || `thread:${d.threadId}`) || millis(d.createdAt) >= cutoff);

  const since = admin.firestore.Timestamp.fromMillis(now.getTime() - EMAIL_WINDOW_DAYS * 86_400_000);
  const classSnap = await db.collection('classifications').where('timestamp', '>=', since).get();
  const emails: EmailRow[] = classSnap.docs.map(doc => doc.data() as any).filter(d => !d.dryRun).map(d => ({
    threadId: d.threadId ?? '', taskId: d.taskId ?? null, subject: d.subject ?? '', fromEmail: d.fromEmail ?? '', atMs: millis(d.timestamp),
  }));

  const threads = new Set(shown.map(d => d.threadId).filter(Boolean));
  const taskIds = [...new Set([...shown, ...emails.filter(e => threads.has(e.threadId))].map(d => bareTaskId(d.taskId)).filter(Boolean))];
  const tasks = new Map<string, TaskRow>();
  await Promise.all(taskIds.map(async taskId => {
    const doc = await db.collection('clickupTasks').doc(taskId).get();
    if (doc.exists) tasks.set(taskId, { taskId, ...(doc.data() as Omit<TaskRow, 'taskId'>) });
  }));

  const tickets = buildTickets({ drafts: shown, tasks, emails });
  const counts: Record<TicketState, number> = { 'in-inbox': 0, unchecked: 0, waiting: 0, closed: 0 };
  for (const ticket of tickets) counts[ticket.state]++;
  const sweepDoc = await db.collection(SWEEP_STATUS.collection).doc(SWEEP_STATUS.doc).get();
  const lastSweepMs = Math.max(millis(sweepDoc.get('at')), ...drafts.map(d => millis(d.lastCheckedAt)));
  return { tickets, stats: outcomeStats(drafts), counts, lastSweepAt: lastSweepMs ? iso(lastSweepMs) : null };
}
