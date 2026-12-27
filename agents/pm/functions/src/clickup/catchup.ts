import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { getConfig } from '../firestore/config';
import { getClickUpListsMap, hasCompletionDraftForTask, taskClosedByReply } from '../firestore/db';
import { getStatusMaps, meaningOf } from './statuses';
import { handleDraftTrigger, resolveDraftTriggers, type ClickUpTaskState } from './webhook';

export interface CatchUpTask {
  id:            string;
  name?:         string;
  status?:       { status?: string } | null;
  list?:         { id?: string } | null;
  tags?:         Array<{ name?: string }>;
  date_closed?:  string | null;
}

export interface CatchUpOptions {
  recencyDays: number | null;
  cap: number;
  dryRun: boolean;
  forceDraft?: boolean;
}

export interface CatchUpOutcome {
  taskId:   string;
  taskName: string;
  fired:    boolean;
  reason:   string;
}

const DAY_MS = 86_400_000;

export function withinRecency(closedAtMs: number | null, nowMs: number, recencyDays: number | null): boolean {
  if (recencyDays == null) return true;
  if (closedAtMs == null)  return false;
  return nowMs - closedAtMs <= recencyDays * DAY_MS;
}

export function catchUpDecision(args: {
  status:          string;
  triggerStatuses: readonly string[];
  hasMessageId:    boolean;
  hasDraft:        boolean;
  closedAtMs:      number | null;
  nowMs:           number;
  recencyDays:     number | null;
}): { fire: boolean; reason: string } {
  const st       = (args.status || '').toLowerCase();
  const triggers = args.triggerStatuses.map(s => s.toLowerCase());
  if (!triggers.includes(st))                                      return { fire: false, reason: 'not-a-trigger-status' };
  if (!withinRecency(args.closedAtMs, args.nowMs, args.recencyDays)) return { fire: false, reason: 'stale-or-no-close-ts' };
  if (!args.hasMessageId)                                          return { fire: false, reason: 'no-linked-email' };
  if (args.hasDraft)                                               return { fire: false, reason: 'draft-exists' };
  return { fire: true, reason: 'missed-draft' };
}

export async function runCatchUp(tasks: CatchUpTask[], opts: CatchUpOptions): Promise<CatchUpOutcome[]> {
  const nowMs    = Date.now();
  const cfg      = await getConfig();
  const listsMap = await getClickUpListsMap();
  const maps     = await getStatusMaps();
  const outcomes: CatchUpOutcome[] = [];
  let fired = 0;

  for (const task of tasks) {
    const taskId   = task.id;
    const taskName = task.name ?? '';
    const status   = task.status?.status ?? '';
    const meanings = maps.get(task.list?.id ?? '');
    const { triggerStatuses, isDirectRelease } = resolveDraftTriggers(task.tags, task.list?.id ?? '', cfg, listsMap, meanings);

    if (!triggerStatuses.map(s => s.toLowerCase()).includes(status.toLowerCase())) continue;
    const closedAtMs = task.date_closed ? Number(task.date_closed) : null;
    if (!withinRecency(closedAtMs, nowMs, opts.recencyDays)) {
      outcomes.push({ taskId, taskName, fired: false, reason: 'stale-or-no-close-ts' });
      continue;
    }

    // Saving new meanings must not write to clients about tickets that were already finished.
    if (meanings && opts.recencyDays != null && closedAtMs != null && closedAtMs < meanings.savedAtMs) {
      outcomes.push({ taskId, taskName, fired: false, reason: 'closed-before-meanings-saved' });
      continue;
    }

    const classSnap = await db.collection('classifications').where('taskId', '==', taskId).limit(1).get();
    const linked    = classSnap.empty ? null : classSnap.docs[0];
    const messageId = linked?.data().messageId ?? null;
    const hasDraft  = !!messageId && await hasCompletionDraftForTask(taskId);

    const decision = catchUpDecision({
      status, triggerStatuses, hasMessageId: !!messageId, hasDraft,
      closedAtMs, nowMs, recencyDays: opts.recencyDays,
    });

    if (!decision.fire) {
      outcomes.push({ taskId, taskName, fired: false, reason: decision.reason });
      continue;
    }

    if (await taskClosedByReply(taskId)) {
      outcomes.push({ taskId, taskName, fired: false, reason: 'closed-by-own-reply' });
      continue;
    }

    if (fired >= opts.cap) {
      outcomes.push({ taskId, taskName, fired: false, reason: 'cap-reached' });
      continue;
    }

    if (opts.dryRun) {
      outcomes.push({ taskId, taskName, fired: false, reason: 'would-fire (dry-run)' });
      continue;
    }

    const state: ClickUpTaskState = {
      taskId,
      taskName,
      status,
      statusColor: '#cccccc',
      listId:      task.list?.id ?? '',
      listName:    '',
      assignees:   [],
      dueDate:     null,
      priority:    null,
      dateCreated: null,
      dateClosed:  task.date_closed ?? null,
      lastUpdated: admin.firestore.Timestamp.now(),
      classificationId: linked?.id ?? null,
      messageId,
      ...(linked?.data().urgencyTier    ? { urgencyTier:   linked.data().urgencyTier as 'low' | 'medium' | 'high' } : {}),
      ...(linked?.data().suggested_mode ? { suggestedMode: linked.data().suggested_mode as string } : {}),
    };

    try {
      logger.info('Draft catch-up: firing missed draft', { taskId, taskName, status, isDirectRelease, closedAtMs });
      const reason = await handleDraftTrigger(taskId, { ...state, statusMeaning: meanings && meaningOf(meanings, status) }, status, isDirectRelease, { forceDraft: opts.forceDraft });
      const created = reason === 'draft-created' || reason === 'scheduled';
      if (created) fired++;
      outcomes.push({ taskId, taskName, fired: created, reason });
    } catch (err: any) {
      logger.error('Draft catch-up: handleDraftTrigger threw', { taskId, err: err?.message });
      outcomes.push({ taskId, taskName, fired: false, reason: `error: ${err?.message ?? 'unknown'}` });
    }
  }

  const firedList = outcomes.filter(o => o.fired).map(o => o.taskId);
  logger.info('Draft catch-up complete', {
    scanned: tasks.length, eligible: outcomes.length, fired: firedList.length, firedList, dryRun: opts.dryRun,
  });
  return outcomes;
}

export async function catchUpByTaskIds(taskIds: string[], opts: Omit<CatchUpOptions, 'recencyDays'>): Promise<CatchUpOutcome[]> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const tasks: CatchUpTask[] = [];
  for (const taskId of taskIds) {
    const res = await fetch(`https://api.clickup.com/api/v2/task/${taskId}`, { headers: { Authorization: token } });
    if (!res.ok) {
      logger.warn('Draft catch-up: could not fetch task', { taskId, status: res.status });
      continue;
    }
    const t = await res.json() as any;
    tasks.push({ id: t.id, name: t.name, status: t.status, list: t.list, tags: t.tags, date_closed: t.date_closed });
  }
  return runCatchUp(tasks, { ...opts, recencyDays: null, forceDraft: true });
}
