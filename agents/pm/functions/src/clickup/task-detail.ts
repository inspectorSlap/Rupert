import * as logger from 'firebase-functions/logger';

const BASE_URL = 'https://api.clickup.com/api/v2';

function getToken(): string {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');
  return token;
}

export function parseTaskIdFromUrl(input: string): string {
  const trimmed = input.trim();
  const match   = trimmed.match(/\/t\/([a-zA-Z0-9]+)/);
  return match ? match[1] : trimmed;
}

export interface TaskDetail {
  taskId:         string;
  taskName:       string;
  taskUrl:        string;
  status:         string;
  statusColor?:   string;
  listName:       string;
  listId?:        string;
  folderName?:    string;
  spaceName?:     string;
  assignees:      string[];
  creator?:       string;
  priority:       { id: string; label: string } | null;
  dueDate:        string | null;
  dateCreated:    string | null;
  dateClosed:     string | null;
  dateUpdated:    string | null;
  description:    string;
  textContent?:   string;
  tags:           string[];
  customFields:   Array<{ id: string; name: string; type: string; value: any }>;
  timeEstimateMs: number | null;
  timeSpentMs:    number | null;
  watchers:       string[];
  checklists:     Array<{ name: string; resolved: number; total: number }>;
  subtasks:       Array<{ taskId: string; taskName: string; status: string }>;
}

export interface TaskComment {
  id:          string;
  authorName:  string;
  authorEmail: string;
  createdAt:   string;
  text:        string;
  reactions:   Array<{ user: string; reaction: string }>;
}

export interface TimeEntry {
  id:          string;
  userName:    string;
  userEmail:   string;
  startAt:     string;
  endAt:       string;
  durationMs:  number;
  description: string;
  billable:    boolean;
}

export interface TaskFull {
  detail:         TaskDetail;
  comments:       TaskComment[];
  timeEntries:    TimeEntry[];
  totalTrackedMs: number;
}

async function _fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { Authorization: getToken() } });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ClickUp ${res.status} on ${url.replace(/[?&]archived=false/, '')}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

function _toIso(v: any): string | null {
  if (!v) return null;
  const ms = typeof v === 'number' ? v : parseInt(String(v));
  return isFinite(ms) ? new Date(ms).toISOString() : null;
}

let _cachedTeamId: string | null = null;

async function _getTeamId(): Promise<string> {
  if (_cachedTeamId) return _cachedTeamId;
  const data = await _fetchJson(`${BASE_URL}/team`);
  const teams = data.teams ?? [];
  if (!teams.length) throw new Error('No ClickUp team available on this token');
  _cachedTeamId = String(teams[0].id);
  return _cachedTeamId;
}

export async function getTaskDetail(taskIdOrUrl: string): Promise<TaskDetail> {
  const taskId = parseTaskIdFromUrl(taskIdOrUrl);
  const data = await _fetchJson(`${BASE_URL}/task/${taskId}?include_subtasks=true`);
  return {
    taskId:      data.id ?? taskId,
    taskName:    data.name ?? '',
    taskUrl:     data.url ?? `https://app.clickup.com/t/${data.id ?? taskId}`,
    status:      data.status?.status ?? '',
    statusColor: data.status?.color,
    listName:    data.list?.name ?? '',
    listId:      data.list?.id,
    folderName:  data.folder?.name,
    spaceName:   data.space?.name,
    assignees:   (data.assignees ?? []).map((a: any) => a.username || a.email || String(a.id)),
    creator:     data.creator?.username || data.creator?.email,
    priority:    data.priority ? { id: String(data.priority.id), label: data.priority.priority ?? '' } : null,
    dueDate:     _toIso(data.due_date),
    dateCreated: _toIso(data.date_created),
    dateClosed:  _toIso(data.date_closed),
    dateUpdated: _toIso(data.date_updated),
    description: data.description ?? '',
    textContent: data.text_content ?? '',
    tags:        (data.tags ?? []).map((t: any) => t.name).filter(Boolean),
    customFields: (data.custom_fields ?? []).map((f: any) => ({
      id:    f.id,
      name:  f.name,
      type:  f.type ?? '',
      value: f.value ?? null,
    })),
    timeEstimateMs: data.time_estimate != null ? Number(data.time_estimate) : null,
    timeSpentMs:    data.time_spent    != null ? Number(data.time_spent)    : null,
    watchers:       (data.watchers ?? []).map((w: any) => w.username || w.email || String(w.id)),
    checklists:     (data.checklists ?? []).map((c: any) => ({
      name:     c.name ?? '',
      resolved: c.resolved ?? 0,
      total:    (c.resolved ?? 0) + (c.unresolved ?? 0),
    })),
    subtasks: (data.subtasks ?? []).map((s: any) => ({
      taskId:   s.id,
      taskName: s.name ?? '',
      status:   s.status?.status ?? '',
    })),
  };
}

export async function getTaskComments(taskIdOrUrl: string): Promise<TaskComment[]> {
  const taskId = parseTaskIdFromUrl(taskIdOrUrl);
  const data = await _fetchJson(`${BASE_URL}/task/${taskId}/comment`);
  return (data.comments ?? []).map((c: any) => {
    const text = Array.isArray(c.comment)
      ? c.comment.map((seg: any) => seg.text ?? '').join('')
      : (c.comment_text ?? '');
    return {
      id:          c.id ?? '',
      authorName:  c.user?.username ?? '',
      authorEmail: c.user?.email ?? '',
      createdAt:   _toIso(c.date) ?? '',
      text:        text,
      reactions:   (c.reactions ?? []).map((r: any) => ({
        user:     r.user?.username ?? '',
        reaction: r.reaction ?? '',
      })),
    };
  });
}

export async function getTaskTimeEntries(taskIdOrUrl: string): Promise<TimeEntry[]> {
  const taskId = parseTaskIdFromUrl(taskIdOrUrl);
  const teamId = await _getTeamId();
  const url = `${BASE_URL}/team/${teamId}/time_entries?task_id=${encodeURIComponent(taskId)}&start_date=0`;
  const data = await _fetchJson(url);
  return (data.data ?? []).map((e: any) => ({
    id:          e.id ?? '',
    userName:    e.user?.username ?? '',
    userEmail:   e.user?.email ?? '',
    startAt:     _toIso(e.start) ?? '',
    endAt:       _toIso(e.end) ?? '',
    durationMs:  parseInt(String(e.duration ?? '0')) || 0,
    description: e.description ?? '',
    billable:    !!e.billable,
  }));
}

export async function getTaskFull(taskIdOrUrl: string): Promise<TaskFull> {
  const [detail, comments, timeEntries] = await Promise.all([
    getTaskDetail(taskIdOrUrl),
    getTaskComments(taskIdOrUrl).catch(err => {
      logger.warn('getTaskComments failed — returning empty', { taskIdOrUrl, err: err?.message });
      return [] as TaskComment[];
    }),
    getTaskTimeEntries(taskIdOrUrl).catch(err => {
      logger.warn('getTaskTimeEntries failed — returning empty', { taskIdOrUrl, err: err?.message });
      return [] as TimeEntry[];
    }),
  ]);
  const totalTrackedMs = timeEntries.reduce((sum, e) => sum + (e.durationMs || 0), 0);
  return { detail, comments, timeEntries, totalTrackedMs };
}

export type ManyResult = TaskFull | { taskIdOrUrl: string; error: string };

export async function getManyTasksFull(
  taskIdsOrUrls: string[],
  concurrency = 6,
): Promise<ManyResult[]> {
  const results: ManyResult[] = new Array(taskIdsOrUrls.length);
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, taskIdsOrUrls.length) },
    async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= taskIdsOrUrls.length) return;
        const item = taskIdsOrUrls[idx];
        try {
          results[idx] = await getTaskFull(item);
        } catch (err: any) {
          results[idx] = { taskIdOrUrl: item, error: err?.message ?? String(err) };
        }
      }
    },
  );
  await Promise.all(workers);
  return results;
}
