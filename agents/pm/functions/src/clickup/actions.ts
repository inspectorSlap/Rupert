import { getClickUpListsMap } from '../firestore/db';
import { ClassificationResult } from '../classifier/classify';
import { ParsedEmail, EmailAttachment } from '../gmail/reader';
import { makeCache } from '../utils/cache';
import { CACHE_TTL_MS, CLICKUP_ERROR_TRUNCATE_CHARS } from '../utils/constants';
import * as logger from 'firebase-functions/logger';
import { getConfig } from '../firestore/config';
import { isOperatorEmail } from '../platform/state-conditional-substrate';
import { createAttachmentForm } from './attachment-form';
import { closingStatus, getStatusMaps, openStatusNames } from './statuses';
import { sayWhen } from '../platform/local-time';
import { zone } from '../profile/settings';

const BASE_URL = 'https://api.clickup.com/api/v2';

function getToken(): string {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');
  return token;
}

const _teamCache = makeCache<Array<{ id: number; email: string }>>();

async function getClickUpTeamMembers(): Promise<Array<{ id: number; email: string }>> {
  const cached = _teamCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;

  const res = await fetch(`${BASE_URL}/team`, { headers: { Authorization: getToken() } });
  if (!res.ok) {
    logger.warn('Failed to fetch ClickUp team members', { status: res.status });
    return [];
  }

  const data    = await res.json() as any;
  const members: Array<{ id: number; email: string }> = [];

  for (const team of data.teams ?? []) {
    for (const m of team.members ?? []) {
      if (m.user?.id && m.user?.email) {
        members.push({ id: m.user.id, email: (m.user.email as string).toLowerCase() });
      }
    }
  }
  return _teamCache.set(members);
}

export async function resolveAssigneeIds(emails: string[]): Promise<number[]> {
  if (!emails.length) return [];
  const members = await getClickUpTeamMembers();
  return emails
    .map(e => members.find(m => m.email === e.toLowerCase()))
    .filter((m): m is { id: number; email: string } => !!m)
    .map(m => m.id);
}

export interface ClickUpTaskResult {
  taskId:  string;
  taskUrl: string;
  created: boolean;
}

export async function createTask(
  email: ParsedEmail,
  classification: ClassificationResult
): Promise<ClickUpTaskResult> {
  const { task, list } = classification;

  if (!task || !list) {
    throw new Error('Cannot create task: missing task details or list');
  }

  const listsMap = await getClickUpListsMap();
  const listDoc = listsMap[list];
  if (!listDoc?.clickupListId) {
    throw new Error(`ClickUp list ID not configured for "${list}". Add it in the dashboard Config tab.`);
  }
  const listId = listDoc.clickupListId;

  const token = getToken();

  const description = buildDescription(email, task.description);

  const assignees = await resolveAssigneeIds(listDoc.assigneeEmails ?? []);

  const res = await fetch(`${BASE_URL}/list/${listId}/task`, {
    method:  'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body:    JSON.stringify({
      name:          task.title,
      description,
      priority:      task.priority,
      tags:          task.tags,
      assignees,
      custom_fields: [],
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp create task failed ${res.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
  }

  const responseData = await res.json() as any;
  const taskId  = responseData.id as string;
  const taskUrl = responseData.url as string;

  logger.info('ClickUp task created', { taskId, taskUrl, list, title: task.title });

  await uploadAttachments(taskId, email.attachments ?? []);
  return { taskId, taskUrl, created: true };
}

export async function editOrCreateTask(
  email: ParsedEmail,
  classification: ClassificationResult
): Promise<ClickUpTaskResult> {
  const { task, list } = classification;

  if (!task || !list) {
    throw new Error('Cannot edit/create task: missing task details or list');
  }

  const token = getToken();

  if (classification.taskId) {
    const knownTaskId = classification.taskId;
    const commentRes = await fetch(`${BASE_URL}/task/${knownTaskId}/comment`, {
      method:  'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        comment_text: buildUpdateComment(email, task.description, isOperatorEmail(email.fromEmail)),
        notify_all:   false,
      }),
    });

    if (!commentRes.ok) {
      const text = await commentRes.text().catch(() => '');
      throw new Error(`ClickUp add comment failed ${commentRes.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
    }

    const taskRes = await fetch(`${BASE_URL}/task/${knownTaskId}`, {
      headers: { Authorization: token },
    });
    const taskData  = taskRes.ok ? await taskRes.json() as any : {};
    const taskUrl   = taskData.url ?? `https://app.clickup.com/t/${knownTaskId}`;

    await uploadAttachments(knownTaskId, email.attachments ?? []);
    logger.info('ClickUp task updated via comment (thread lookup)', { taskId: knownTaskId, taskUrl, list });
    return { taskId: knownTaskId, taskUrl, created: false };
  }

  const listsMap = await getClickUpListsMap();
  const listDoc  = listsMap[list];
  if (!listDoc?.clickupListId) throw new Error(`ClickUp list ID not configured for "${list}". Add it in the dashboard Config tab.`);
  const listId   = listDoc.clickupListId;

  const searchUrl = new URL(`${BASE_URL}/list/${listId}/task`);
  searchUrl.searchParams.set('order_by', 'updated');
  searchUrl.searchParams.set('reverse',  'true');
  searchUrl.searchParams.set('subtasks', 'false');
  for (const s of await openStatusNames(listId) ?? ['open', 'in progress', 'in review']) {
    searchUrl.searchParams.append('statuses[]', s);
  }

  const searchRes = await fetch(searchUrl.toString(), {
    headers: { Authorization: token },
  });

  if (!searchRes.ok) {
    const text = await searchRes.text().catch(() => '');
    throw new Error(`ClickUp list tasks failed ${searchRes.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
  }

  const searchData = await searchRes.json() as any;
  const tasks: any[] = searchData.tasks ?? [];
  const cfg   = await getConfig();
  const match = findBestMatch(task.title, tasks, cfg.fuzzyMatchThreshold);

  if (match) {
    const commentRes = await fetch(`${BASE_URL}/task/${match.id}/comment`, {
      method:  'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        comment_text: buildUpdateComment(email, task.description, isOperatorEmail(email.fromEmail)),
        notify_all:   false,
      }),
    });

    if (!commentRes.ok) {
      const text = await commentRes.text().catch(() => '');
      throw new Error(`ClickUp add comment failed ${commentRes.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
    }

    logger.info('ClickUp task updated via comment (fuzzy match)', { taskId: match.id, taskUrl: match.url, list });
    await uploadAttachments(match.id, email.attachments ?? []);
    return { taskId: match.id, taskUrl: match.url, created: false };
  }

  logger.info('No matching task found for edit action, creating new task', { list, title: task.title });
  return createTask(email, classification);
}

async function uploadAttachments(taskId: string, attachments: EmailAttachment[]): Promise<void> {
  for (const att of attachments) {
    try {
      await uploadAttachment(taskId, att);
      logger.info('Attachment uploaded to ClickUp task', { taskId, filename: att.filename });
    } catch (err) {
      logger.warn('Failed to upload attachment — skipping', { filename: att.filename, err });
    }
  }
}

function buildDescription(email: ParsedEmail, aiDescription: string): string {
  return [
    aiDescription,
    '',
    '---',
    `**Source email:** ${email.subject}`,
    `**From:** ${email.from}`,
    `**Date:** ${sayWhen(email.date, zone, 'full', email.date)}`,
  ].join('\n');
}

function buildUpdateComment(email: ParsedEmail, aiDescription: string, senderIsOperator: boolean): string {
  const header = senderIsOperator ? '📧 **Update from operator**' : '📧 **Update from client email**';
  return [
    header,
    '',
    stripEmailArtifacts(aiDescription),
    '',
    `---`,
    `**Subject:** ${email.subject}`,
    `**From:** ${email.from}`,
    `**Date:** ${sayWhen(email.date, zone, 'full', email.date)}`,
  ].join('\n');
}

function stripEmailArtifacts(text: string): string {
  if (!text) return text;
  const lines = text.split('\n');
  let cutAt = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^On .+wrote:\s*$/i.test(line)) { cutAt = Math.min(cutAt, i); break; }
    if (/^--\s*$/.test(line)) { cutAt = Math.min(cutAt, i); break; }
    if (/^Sent from my /i.test(line)) { cutAt = Math.min(cutAt, i); break; }
    if (/^>\s?/.test(line)) {
      let run = 1;
      while (i + run < lines.length && /^>\s?/.test(lines[i + run])) run++;
      if (run >= 3) { cutAt = Math.min(cutAt, i); break; }
    }
  }
  return lines.slice(0, cutAt).join('\n').trimEnd();
}

const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'of', 'to', 'in', 'on']);

function findBestMatch(candidateTitle: string, tasks: any[], threshold: number): any | null {
  const candidateWords = tokenize(candidateTitle, STOP_WORDS);
  if (candidateWords.length === 0) return null;

  let bestScore = 0;
  let bestTask:  any | null = null;

  for (const task of tasks) {
    const taskWords = tokenize(task.name ?? '', STOP_WORDS);
    const overlap   = candidateWords.filter(w => taskWords.includes(w)).length;
    const score     = overlap / Math.max(candidateWords.length, taskWords.length);

    if (score > bestScore) {
      bestScore = score;
      bestTask  = task;
    }
  }

  return bestScore >= threshold ? bestTask : null;
}

async function uploadAttachment(
  taskId: string,
  attachment: { filename: string; mimeType: string; data: Buffer }
): Promise<void> {
  const token = getToken();

  const form = createAttachmentForm(attachment.data, attachment.filename, attachment.mimeType);

  const res = await fetch(`https://api.clickup.com/api/v2/task/${taskId}/attachment`, {
    method:  'POST',
    headers: { Authorization: token },
    body:    form,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp attachment upload failed ${res.status}: ${text}`);
  }
}

function tokenize(text: string, stopWords: Set<string>): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopWords.has(w));
}

/** Closes a ticket, and throws if it is still open afterwards. The comment is tried either way. */
export async function closeTask(taskId: string, comment?: string): Promise<void> {
  const token = getToken();
  const read = async (): Promise<{ list?: { id?: string }; status?: { status?: string; type?: string } } | null> => {
    const res = await fetch(`${BASE_URL}/task/${taskId}`, { headers: { Authorization: token } });
    return res.ok ? await res.json() as any : null;
  };
  // Only a list with saved meanings has its own closing status, so nothing more is read when no list has any.
  const status = (await getStatusMaps()).size ? await closingStatus((await read())?.list?.id ?? '') : 'Closed';

  const updateRes = await fetch(`${BASE_URL}/task/${taskId}`, {
    method:  'PUT',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ status }),
  });

  let failure: Error | undefined;
  if (!updateRes.ok) {
    const text = await updateRes.text().catch(() => '');
    const alreadyClosed = (await read().catch(() => null))?.status?.type === 'closed';
    if (!alreadyClosed) failure = new Error(`ClickUp did not close the ticket (${updateRes.status}, status "${status}"): ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
  }

  if (comment) {
    await addCommentToTask(taskId, comment)
      .catch((err: any) => logger.error('The comment on a closed ticket was not posted', { taskId, err: err?.message }));
  }
  if (failure) throw failure;

  logger.info('ClickUp task closed', { taskId });
}

export async function addCommentToTask(taskId: string, commentText: string): Promise<void> {
  const token   = getToken();
  const res     = await fetch(`${BASE_URL}/task/${taskId}/comment`, {
    method:  'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ comment_text: commentText, notify_all: false }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp addComment failed ${res.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
  }

  logger.info('Comment added to ClickUp task', { taskId });
}

export async function updateTaskDescription(taskId: string, description: string): Promise<void> {
  const token = getToken();
  const res   = await fetch(`${BASE_URL}/task/${taskId}`, {
    method:  'PUT',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ description }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp updateDescription failed ${res.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
  }

  logger.info('ClickUp task description updated', { taskId });
}
