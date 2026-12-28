import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { atClock, instantOf, isDay } from '../platform/local-time';
import { zone } from '../profile/settings';

const momentOf = (value: string | null | undefined): number | null => instantOf(value, zone)?.getTime() ?? null;

const MAX_MATCHES_DEFAULT = 50;
const MAX_MATCHES_HARD_CAP = 200;

export interface BulkFilter {
  listName?:        string;
  statusIn?:        string[];
  titleContains?:   string;
  assigneeContains?: string;
  createdAfter?:    string;
  createdBefore?:   string;
  maxMatches?:      number;
}

export interface BulkChanges {
  status?:         string;
  addAssignees?:   string[];
  removeAssignees?: string[];
  priority?:       1 | 2 | 3 | 4;
  dueDate?:        string | null;
}

export interface BulkUpdateResult {
  matchedCount:   number;
  applied:        boolean;
  sample:         Array<{ taskId: string; taskName: string; listName: string; status: string; taskUrl: string }>;
  byList:         Record<string, number>;
  updated?:       Array<{ taskId: string; taskName: string }>;
  failed?:        Array<{ taskId: string; error: string }>;
  note?:          string;
}

export interface LinkResult {
  ok:        boolean;
  taskA:     { id: string; name: string; url: string };
  taskB:     { id: string; name: string; url: string };
  ambiguous?: { side: 'A' | 'B'; query: string; candidates: Array<{ taskId: string; taskName: string; listName: string }> };
  notFound?:  { side: 'A' | 'B'; query: string };
}

export async function resolveTaskByQuery(query: string): Promise<
  | { kind: 'found';     task: { taskId: string; taskName: string; listName: string; taskUrl: string } }
  | { kind: 'ambiguous'; candidates: Array<{ taskId: string; taskName: string; listName: string }> }
  | { kind: 'notFound' }
> {
  const direct = await db.collection('clickupTasks').doc(query).get();
  if (direct.exists) {
    const d = direct.data() as any;
    return { kind: 'found', task: { taskId: d.taskId, taskName: d.taskName, listName: d.listName, taskUrl: d.taskUrl } };
  }

  const needle = query.toLowerCase().trim();
  if (!needle) return { kind: 'notFound' };

  const all = await db.collection('clickupTasks').get();
  const matches = all.docs
    .map(d => d.data() as any)
    .filter(t => t.taskName?.toLowerCase().includes(needle))
    .sort((a, b) => {
      const aClosed = !!a.dateClosed, bClosed = !!b.dateClosed;
      if (aClosed !== bClosed) return aClosed ? 1 : -1;
      const aMs = a.lastUpdated?.toMillis?.() ?? 0;
      const bMs = b.lastUpdated?.toMillis?.() ?? 0;
      return bMs - aMs;
    });

  if (matches.length === 0) return { kind: 'notFound' };
  if (matches.length === 1) {
    const t = matches[0];
    return { kind: 'found', task: { taskId: t.taskId, taskName: t.taskName, listName: t.listName, taskUrl: t.taskUrl } };
  }
  const exact = matches.find(t => t.taskName?.toLowerCase() === needle);
  if (exact) return { kind: 'found', task: { taskId: exact.taskId, taskName: exact.taskName, listName: exact.listName, taskUrl: exact.taskUrl } };

  return {
    kind: 'ambiguous',
    candidates: matches.slice(0, 10).map(t => ({ taskId: t.taskId, taskName: t.taskName, listName: t.listName })),
  };
}

export interface QueryFilter extends BulkFilter {
  closedAfter?:  string;
  closedBefore?: string;
  openOrClosed?: 'open' | 'closed';
}

export interface QueryResult {
  matchedCount: number;
  tasks: Array<{
    taskId:      string;
    taskName:    string;
    listName:    string;
    listKey:     string;
    status:      string;
    assignees:   string[];
    dateCreated: string | null;
    dateClosed:  string | null;
    dueDate:     string | null;
    taskUrl:     string;
  }>;
  byList:       Record<string, number>;
  byStatus:     Record<string, number>;
  note?:        string;
}

async function _filterCachedTasks(filter: QueryFilter): Promise<any[]> {
  const snap = await db.collection('clickupTasks').get();
  const all = snap.docs.map(d => d.data() as any);

  const listNeedle  = filter.listName?.toLowerCase().trim();
  const titleNeedle = filter.titleContains?.toLowerCase().trim();
  const asgNeedle   = filter.assigneeContains?.toLowerCase().trim();
  const statusSet   = filter.statusIn?.length ? new Set(filter.statusIn.map(s => s.toLowerCase())) : null;

  const createdAfterMs  = momentOf(filter.createdAfter);
  const createdBeforeMs = momentOf(filter.createdBefore);
  const closedAfterMs   = momentOf(filter.closedAfter);
  const closedBeforeMs  = momentOf(filter.closedBefore);


  return all.filter(t => {
    if (listNeedle  && !(t.listName?.toLowerCase().includes(listNeedle) || t.listKey?.toLowerCase().includes(listNeedle))) return false;
    if (titleNeedle && !t.taskName?.toLowerCase().includes(titleNeedle)) return false;
    if (statusSet   && !statusSet.has((t.status ?? '').toLowerCase())) return false;
    if (asgNeedle) {
      const asgs = (t.assignees ?? []) as string[];
      if (!asgs.some(a => a.toLowerCase().includes(asgNeedle))) return false;
    }
    if (filter.openOrClosed === 'open'   && t.dateClosed)  return false;
    if (filter.openOrClosed === 'closed' && !t.dateClosed) return false;
    if (createdAfterMs != null || createdBeforeMs != null) {
      const created = momentOf(t.dateCreated);
      if (created == null) return false;
      if (createdAfterMs  != null && created <  createdAfterMs)  return false;
      if (createdBeforeMs != null && created >= createdBeforeMs) return false;
    }
    if (closedAfterMs != null || closedBeforeMs != null) {
      const closed = momentOf(t.dateClosed);
      if (closed == null) return false;
      if (closedAfterMs  != null && closed <  closedAfterMs)  return false;
      if (closedBeforeMs != null && closed >= closedBeforeMs) return false;
    }
    return true;
  });
}

export async function queryClickupTasks(filter: QueryFilter): Promise<QueryResult> {
  const cap = Math.min(filter.maxMatches ?? 100, 500);
  const matched = await _filterCachedTasks(filter);
  const matchedCount = matched.length;
  matched.sort((a, b) => {
    const aMs = momentOf(a.dateCreated) ?? a.lastUpdated?.toMillis?.() ?? 0;
    const bMs = momentOf(b.dateCreated) ?? b.lastUpdated?.toMillis?.() ?? 0;
    return bMs - aMs;
  });
  const tasks = matched.slice(0, cap).map(t => ({
    taskId:      t.taskId,
    taskName:    t.taskName,
    listName:    t.listName ?? '',
    listKey:     t.listKey  ?? '',
    status:      t.status   ?? '',
    assignees:   (t.assignees ?? []) as string[],
    dateCreated: t.dateCreated ?? null,
    dateClosed:  t.dateClosed  ?? null,
    dueDate:     t.dueDate     ?? null,
    taskUrl:     t.taskUrl     ?? '',
  }));

  const byList: Record<string, number>   = {};
  const byStatus: Record<string, number> = {};
  for (const t of matched) {
    byList[t.listName ?? 'unknown']      = (byList[t.listName ?? 'unknown'] ?? 0) + 1;
    byStatus[t.status ?? 'unknown']      = (byStatus[t.status ?? 'unknown'] ?? 0) + 1;
  }
  const note = matchedCount > cap ? `Capped at ${cap} of ${matchedCount} matches — narrow the filter or raise maxMatches.` : undefined;
  return { matchedCount, tasks, byList, byStatus, note };
}

async function _resolveAssigneeIdsByName(names: string[], token: string): Promise<{ ids: number[]; notFound: string[] }> {
  if (!names.length) return { ids: [], notFound: [] };
  const teamsRes = await fetch('https://api.clickup.com/api/v2/team', {
    headers: { Authorization: token },
  });
  if (!teamsRes.ok) throw new Error(`ClickUp /team API ${teamsRes.status}`);
  const teamsData = await teamsRes.json() as any;
  const allMembers: { id: number; username: string; email: string }[] =
    (teamsData.teams ?? []).flatMap((t: any) => t.members?.map((m: any) => m.user) ?? []);

  const ids: number[] = [];
  const notFound: string[] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    const found = allMembers.find(m =>
      m.username?.toLowerCase().includes(lower) ||
      m.email?.toLowerCase().includes(lower)
    );
    if (found) ids.push(found.id);
    else notFound.push(name);
  }
  return { ids, notFound };
}

export async function bulkUpdateTasks(
  filter: BulkFilter,
  changes: BulkChanges,
  apply: boolean,
): Promise<BulkUpdateResult> {
  const cap = Math.min(filter.maxMatches ?? MAX_MATCHES_DEFAULT, MAX_MATCHES_HARD_CAP);
  const matched = await _filterCachedTasks(filter);
  const matchedCount = matched.length;
  const capped = matched.slice(0, cap);

  const byList: Record<string, number> = {};
  for (const t of capped) byList[t.listName ?? 'unknown'] = (byList[t.listName ?? 'unknown'] ?? 0) + 1;

  const sample = capped.slice(0, 25).map(t => ({
    taskId:   t.taskId,
    taskName: t.taskName,
    listName: t.listName,
    status:   t.status,
    taskUrl:  t.taskUrl,
  }));

  const note = matchedCount > cap
    ? `Filter matched ${matchedCount} tasks — capped at ${cap}. Pass maxMatches up to ${MAX_MATCHES_HARD_CAP} to widen.`
    : undefined;

  if (!apply) {
    return { matchedCount, applied: false, sample, byList, note };
  }

  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  let addAssigneeIds: number[] = [];
  let removeAssigneeIds: number[] = [];
  let assigneeWarnings: string[] = [];
  if (changes.addAssignees?.length || changes.removeAssignees?.length) {
    const [add, rem] = await Promise.all([
      _resolveAssigneeIdsByName(changes.addAssignees ?? [], token),
      _resolveAssigneeIdsByName(changes.removeAssignees ?? [], token),
    ]);
    addAssigneeIds    = add.ids;
    removeAssigneeIds = rem.ids;
    if (add.notFound.length) assigneeWarnings.push(`add: ${add.notFound.join(', ')}`);
    if (rem.notFound.length) assigneeWarnings.push(`remove: ${rem.notFound.join(', ')}`);
  }

  const body: Record<string, any> = {};
  if (changes.status        != null) body.status   = changes.status;
  if (changes.priority      != null) body.priority = changes.priority;
  if (changes.dueDate === null)      body.due_date = null;
  else if (changes.dueDate != null) {
    // ClickUp keeps only the day, on its own workspace's clock, unless it is told there is a time. Noon is the same day on every clock here.
    const wholeDay = isDay(changes.dueDate);
    const due = wholeDay ? atClock(changes.dueDate, '12:00', zone) : instantOf(changes.dueDate, zone);
    if (!due) throw new Error(`"${changes.dueDate}" is not a date. Send YYYY-MM-DD, or YYYY-MM-DDTHH:mm:ss for a time.`);
    body.due_date = due.getTime();
    body.due_date_time = !wholeDay;
  }
  if (addAssigneeIds.length || removeAssigneeIds.length) {
    body.assignees = { add: addAssigneeIds, rem: removeAssigneeIds };
  }

  if (Object.keys(body).length === 0) {
    return { matchedCount, applied: false, sample, byList, note: 'No changes specified — nothing to apply.' };
  }

  const updated: Array<{ taskId: string; taskName: string }> = [];
  const failed:  Array<{ taskId: string; error: string }> = [];
  const CONCURRENCY = 4;
  for (let i = 0; i < capped.length; i += CONCURRENCY) {
    const batch = capped.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map(async t => {
      try {
        const res = await fetch(`https://api.clickup.com/api/v2/task/${t.taskId}`, {
          method:  'PUT',
          headers: { Authorization: token, 'Content-Type': 'application/json' },
          body:    JSON.stringify(body),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`ClickUp ${res.status}: ${errText.slice(0, 120)}`);
        }
        updated.push({ taskId: t.taskId, taskName: t.taskName });
      } catch (err: any) {
        failed.push({ taskId: t.taskId, error: err?.message ?? 'unknown' });
      }
    }));
  }

  logger.info('bulkUpdateTasks: applied', {
    matchedCount, applied: updated.length, failed: failed.length,
    filter, changes: Object.keys(body),
  });

  const finalNote = [
    note,
    assigneeWarnings.length ? `Assignee names not found in workspace — ${assigneeWarnings.join('; ')}` : null,
  ].filter(Boolean).join(' ');

  return {
    matchedCount, applied: true, sample, byList, updated, failed,
    note: finalNote || undefined,
  };
}

export async function linkTasks(queryA: string, queryB: string): Promise<LinkResult> {
  const [resA, resB] = await Promise.all([
    resolveTaskByQuery(queryA),
    resolveTaskByQuery(queryB),
  ]);

  if (resA.kind === 'notFound') {
    return { ok: false, taskA: { id: '', name: '', url: '' }, taskB: { id: '', name: '', url: '' }, notFound: { side: 'A', query: queryA } };
  }
  if (resB.kind === 'notFound') {
    return { ok: false, taskA: { id: '', name: '', url: '' }, taskB: { id: '', name: '', url: '' }, notFound: { side: 'B', query: queryB } };
  }
  if (resA.kind === 'ambiguous') {
    return { ok: false, taskA: { id: '', name: '', url: '' }, taskB: { id: '', name: '', url: '' }, ambiguous: { side: 'A', query: queryA, candidates: resA.candidates } };
  }
  if (resB.kind === 'ambiguous') {
    return { ok: false, taskA: { id: '', name: '', url: '' }, taskB: { id: '', name: '', url: '' }, ambiguous: { side: 'B', query: queryB, candidates: resB.candidates } };
  }

  const a = resA.task, b = resB.task;
  if (a.taskId === b.taskId) {
    throw new Error('Cannot link a task to itself');
  }

  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const res = await fetch(`https://api.clickup.com/api/v2/task/${a.taskId}/link/${b.taskId}`, {
    method:  'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`ClickUp link API ${res.status}: ${errText.slice(0, 200)}`);
  }

  logger.info('linkTasks: linked', { taskA: a.taskId, taskB: b.taskId });

  return {
    ok:    true,
    taskA: { id: a.taskId, name: a.taskName, url: a.taskUrl },
    taskB: { id: b.taskId, name: b.taskName, url: b.taskUrl },
  };
}
