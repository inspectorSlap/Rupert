import { createHash, randomUUID } from 'node:crypto';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { createAttachmentForm } from '../clickup/attachment-form';
import { resolveAssigneeIds } from '../clickup/actions';
import { getClickUpListsMap } from '../firestore/db';
import {
  claimTranscriptTitle, getOpenTaskTitles, normalizeTaskTitle, updateTranscriptTitle, verifyTitleOwnership,
} from './duplicate-guard';
import { verifyTranscriptItems } from './analysis-session';
import { requireOperator } from '../platform/operator-auth';

type Attachment = { filename: string; mimeType: string; data: string };
type Item = {
  itemId: string;
  editToken: string | null;
  title: string;
  description: string;
  priority: number;
  confidence: number | null;
  attachments: Attachment[];
};
type Upload = {
  filename: string;
  status: 'pending' | 'uploading' | 'uploaded' | 'failed' | 'uncertain';
  error?: string;
};
type Destination = { listId: string; listName: string; brand: string; assignees: number[] };
type Task = { taskId: string; taskUrl: string; listName: string; brand: string };
type Operation = {
  fingerprint: string;
  editToken?: string | null;
  sessionId: string;
  itemId: string;
  listKey: string;
  title: string;
  lease: { owner: string; until: number } | null;
  phase: 'ready' | 'creating' | 'held' | 'saved' | 'complete';
  task: Task | null;
  creation?: { listId: string; startedAt: number };
  attachments: Upload[];
  error: string | null;
};
type ResultStatus = 'duplicate' | 'complete' | 'partial' | 'retry' | 'busy' | 'held';

const API = 'https://api.clickup.com/api/v2';
const TIMEOUT_SECONDS = 60;
const LEASE_MS = 90_000;
const VALID_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const MAX_ITEMS = 100;
const MAX_ATTACHMENTS = 50;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const KNOWN_REJECTIONS = new Set([400, 401, 403, 404, 413, 415, 422, 429]);
const UNCERTAIN_UPLOAD = 'ClickUp did not confirm the upload. Check the task for this file before adding it manually.';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function parse(data: unknown): { sessionId: string; listKey: string; items: Item[] } {
  if (Buffer.byteLength(JSON.stringify({ data })) > MAX_REQUEST_BYTES) {
    throw new HttpsError('invalid-argument', 'Submit up to 8 MiB at a time, including encoded attachments.');
  }
  const input = data as { sessionId?: unknown; listKey?: unknown; items?: unknown[] } | null;
  const { sessionId, listKey, items } = input ?? {};
  if (typeof sessionId !== 'string' || !VALID_ID.test(sessionId) ||
      typeof listKey !== 'string' || !listKey || listKey.length > 255 || !Array.isArray(items) || !items.length) {
    throw new HttpsError('invalid-argument', 'An approved session, destination list, and items are required.');
  }
  if (items.length > MAX_ITEMS) throw new HttpsError('invalid-argument', `Submit up to ${MAX_ITEMS} items at a time.`);
  const ids = new Set<string>();
  const parsed = items.map(raw => {
    const item = raw as Partial<Item> | null;
    if (!item || typeof item.itemId !== 'string' || !VALID_ID.test(item.itemId) || ids.has(item.itemId) ||
        (item.editToken != null && (typeof item.editToken !== 'string' || !VALID_ID.test(item.editToken))) ||
        typeof item.title !== 'string' || !item.title.trim() || item.title.length > 512 || typeof item.description !== 'string' ||
        (item.priority != null && ![1, 2, 3, 4].includes(item.priority)) ||
        (item.confidence != null && (!Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1)) ||
        (item.attachments != null && !Array.isArray(item.attachments))) {
      throw new HttpsError('invalid-argument', 'Each approved item needs a unique ID and valid task details.');
    }
    ids.add(item.itemId);
    if ((item.attachments?.length ?? 0) > MAX_ATTACHMENTS) {
      throw new HttpsError('invalid-argument', `An item can have up to ${MAX_ATTACHMENTS} attachments.`);
    }
    const attachments = (item.attachments ?? []).map(attachment => {
      if (!attachment || typeof attachment.filename !== 'string' || !attachment.filename ||
          attachment.filename.length > 255 || typeof attachment.mimeType !== 'string' || attachment.mimeType.length > 255 ||
          typeof attachment.data !== 'string' || attachment.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.data)) {
        throw new HttpsError('invalid-argument', 'Each attachment needs a filename, MIME type, and base64 data.');
      }
      const padding = attachment.data.endsWith('==') ? 2 : attachment.data.endsWith('=') ? 1 : 0;
      if (attachment.data.length / 4 * 3 - padding > MAX_ATTACHMENT_BYTES) {
        throw new HttpsError('invalid-argument', 'Each attachment can be up to 4 MiB.');
      }
      return { filename: attachment.filename, mimeType: attachment.mimeType, data: attachment.data };
    });
    return {
      itemId: item.itemId, editToken: item.editToken ?? null, title: item.title, description: item.description,
      priority: item.priority ?? 3, confidence: item.confidence ?? null, attachments,
    };
  });
  return { sessionId, listKey, items: parsed };
}

function result(op: Operation, status: ResultStatus, message = op.error) {
  return {
    itemId: op.itemId, title: op.title, status, message, attachments: op.attachments,
    editToken: status === 'retry' || status === 'duplicate' ? op.editToken ?? null : null,
    taskId: op.task?.taskId ?? null, taskUrl: op.task?.taskUrl ?? null,
  };
}

async function pushItem(
  fdb: FirebaseFirestore.Firestore,
  operator: string,
  sessionId: string,
  listKey: string,
  item: Item,
  token: string,
  signal: AbortSignal,
  getDestination: () => Promise<Destination | null>,
  getTitles: (listId: string) => ReturnType<typeof getOpenTaskTitles>,
  allowCreate: boolean,
) {
  const ref = fdb.collection('transcriptPushOperations').doc(digest(JSON.stringify([operator, sessionId, item.itemId])));
  const owner = randomUUID();
  const fingerprint = digest(JSON.stringify([
    listKey, item.title, item.description, item.priority, item.confidence,
    item.attachments.map(a => [a.filename, a.mimeType, digest(a.data)]),
  ]));
  const claim = await fdb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const op: Operation = snap.exists ? snap.data() as Operation : {
      fingerprint, sessionId, itemId: item.itemId, listKey, title: item.title, lease: null, phase: 'ready',
      task: null, error: null, attachments: item.attachments.map(a => ({ filename: a.filename, status: 'pending' })),
    };
    if (op.phase === 'complete' || op.phase === 'held') return { response: result(op, op.phase) };
    if (!allowCreate && op.phase === 'ready') {
      return { response: result(op, 'held', 'This review expired before ClickUp accepted the task. Analyze the transcript again to submit it.') };
    }
    if (op.lease && op.lease.until > Date.now()) {
      return { response: result(op, 'busy', 'A previous push is still running. Wait a moment and retry.') };
    }
    if (op.fingerprint !== fingerprint) {
      if (op.phase !== 'ready' || op.task || !op.editToken || op.editToken !== item.editToken) {
        const canEdit = op.phase === 'ready' && !op.task && Boolean(op.editToken);
        return { response: result(op, canEdit ? 'retry' : 'held', canEdit
          ? 'The previous task was rejected. Review these details and push again to update the submission.'
          : 'This item was submitted with different details. Reopen the original submission to resume it.') };
      }
      op.fingerprint = fingerprint;
      op.title = item.title;
      op.listKey = listKey;
      op.attachments = item.attachments.map(a => ({ filename: a.filename, status: 'pending' }));
    }
    if (op.phase === 'creating') {
      op.phase = 'held';
      op.lease = null;
      op.error = 'ClickUp task creation was interrupted. Check ClickUp before submitting this item again.';
      tx.set(ref, op);
      return { response: result(op, 'held') };
    }
    op.attachments = op.attachments.map(file => file.status === 'uploading'
      ? { ...file, status: 'uncertain', error: UNCERTAIN_UPLOAD }
      : file);
    if (op.phase === 'ready') op.editToken = null;
    op.lease = { owner, until: Date.now() + LEASE_MS };
    tx.set(ref, op);
    return { op };
  });
  if (claim.response) return claim.response;
  let op = claim.op;
  let titleRef: FirebaseFirestore.DocumentReference | undefined;

  async function save(
    patch: Partial<Operation>,
    mirror?: (tx: FirebaseFirestore.Transaction, next: Operation) => void,
    titleState?: Parameters<typeof updateTranscriptTitle>[3],
  ) {
    op = await fdb.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() as Operation;
      if (current.lease?.owner !== owner || current.lease.until <= Date.now()) {
        throw new Error('Transcript push ownership expired');
      }
      const title = titleState && titleRef ? await verifyTitleOwnership(tx, titleRef, owner) : undefined;
      const next = { ...current, ...patch };
      tx.set(ref, next);
      if (title && titleRef && titleState) updateTranscriptTitle(tx, titleRef, title, titleState, titleState === 'saved' ? next.task?.taskId : undefined);
      mirror?.(tx, next);
      return next;
    });
  }

  if (!op.task) {
    let destination: Destination | null;
    try {
      destination = await getDestination();
      signal.throwIfAborted();
    } catch {
      await save({ lease: null, editToken: randomUUID(), error: 'The destination list could not be prepared. Retry the push.' });
      return result(op, 'retry');
    }
    if (!destination) {
      await save({ lease: null, editToken: randomUUID(), error: 'The destination list is missing from Config. Restore it and retry.' });
      return result(op, 'retry');
    }

    const normalizedTitle = normalizeTaskTitle(item.title);
    const titleClaim = await claimTranscriptTitle(fdb, destination.listId, normalizedTitle, sessionId, owner, op.lease!.until);
    if (titleClaim.status === 'busy' || titleClaim.status === 'held') {
      const message = titleClaim.status === 'busy'
        ? 'A matching title is being submitted. Wait a moment and retry.'
        : 'A matching title has an unconfirmed ClickUp write. Review it in ClickUp before choosing a different title.';
      await save({
        phase: 'ready', lease: null, editToken: titleClaim.status === 'held' ? randomUUID() : null, error: message,
      });
      return result(op, titleClaim.status === 'busy' ? 'busy' : 'retry');
    }
    async function duplicate(taskId: string, releaseTitle: boolean) {
      await save({
        lease: null, editToken: randomUUID(),
        error: 'A matching open task exists in this list. Open it or change the title to create a separate task.',
      }, undefined, releaseTitle ? 'released' : undefined);
      return { ...result(op, 'duplicate'), taskId, taskUrl: `https://app.clickup.com/t/${encodeURIComponent(taskId)}` };
    }
    if (titleClaim.status === 'duplicate') return duplicate(titleClaim.taskId, false);
    titleRef = titleClaim.ref;
    let titles: Awaited<ReturnType<typeof getOpenTaskTitles>>;
    try {
      titles = await getTitles(destination.listId);
    } catch {
      await save({
        lease: null, editToken: randomUUID(), error: 'Could not check open ClickUp tasks for duplicates. Retry to check again.',
      }, undefined, 'released');
      return result(op, 'retry');
    }
    const matched = titles.get(normalizedTitle)?.find(task => !titleClaim.sameSessionIds.includes(task.id));
    if (matched) return duplicate(matched.id, true);

    await save({ phase: 'creating', error: null, creation: { listId: destination.listId, startedAt: Date.now() } }, undefined, 'creating');
    if (signal.aborted) {
      await save({ phase: 'ready', lease: null, editToken: randomUUID(), error: 'This push ran out of time before submitting the task. Retry the push.' }, undefined, 'released');
      return result(op, 'retry');
    }
    let task: Task;
    try {
      const response = await fetch(`${API}/list/${encodeURIComponent(destination.listId)}/task`, {
        method: 'POST', signal, redirect: 'error',
        headers: { Authorization: token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: item.title, description: item.description, priority: item.priority, assignees: destination.assignees }),
      });
      if (KNOWN_REJECTIONS.has(response.status)) {
        await save({ phase: 'ready', lease: null, editToken: randomUUID(), error: `ClickUp rejected task creation (HTTP ${response.status}). Review the task details and try again.` }, undefined, 'released');
        return result(op, 'retry');
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { id?: unknown };
      if (typeof data.id !== 'string' || !VALID_ID.test(data.id)) throw new Error('No task ID in the ClickUp response');
      task = {
        taskId: data.id,
        taskUrl: `https://app.clickup.com/t/${encodeURIComponent(data.id)}`,
        listName: destination.listName,
        brand: destination.brand,
      };
    } catch {
      await save({
        phase: 'held', lease: null,
        error: 'ClickUp did not confirm task creation. Check ClickUp before submitting this item again.',
      }, undefined, 'held');
      return result(op, 'held');
    }

    const now = Timestamp.now();
    await save({ phase: 'saved', task }, tx => {
      tx.set(fdb.collection('classifications').doc(`transcript_${ref.id}`), {
        messageId: `transcript_${task.taskId}`, threadId: `transcript_${task.taskId}`,
        subject: item.title, from: 'Transcript Tab', fromEmail: 'transcript@rupert.local',
        brand: task.brand, action: 'create', label: 'created', list: listKey,
        taskId: task.taskId, taskUrl: task.taskUrl, taskTitle: item.title,
        reasoning: `Created from Transcript tab (${task.listName})`,
        confidence: item.confidence != null ? `${Math.round(item.confidence * 100)}%` : 'n/a',
        emailDate: now.toDate().toISOString(), timestamp: now, dryRun: false, source: 'transcript',
      });
    }, 'saved');
  }

  const task = op.task!;
  for (const [index, attachment] of item.attachments.entries()) {
    if (signal.aborted) break;
    const previous = op.attachments[index];
    if (previous.status === 'uploaded' || previous.status === 'uncertain') continue;

    const form = createAttachmentForm(Buffer.from(attachment.data, 'base64'), attachment.filename, attachment.mimeType);
    const attachments = [...op.attachments];
    attachments[index] = { filename: attachment.filename, status: 'uploading' };
    await save({ attachments });
    if (signal.aborted) {
      attachments[index] = previous;
      await save({ attachments });
      break;
    }

    let upload: Upload;
    try {
      const response = await fetch(`${API}/task/${encodeURIComponent(task.taskId)}/attachment`, {
        method: 'POST', headers: { Authorization: token }, body: form, signal, redirect: 'error',
      });
      if (response.ok) upload = { filename: attachment.filename, status: 'uploaded' };
      else if (KNOWN_REJECTIONS.has(response.status)) {
        upload = {
          filename: attachment.filename, status: 'failed',
          error: `ClickUp rejected the upload (HTTP ${response.status}). Retry the missing file.`,
        };
      } else {
        upload = {
          filename: attachment.filename, status: 'uncertain',
          error: `HTTP ${response.status}. ${UNCERTAIN_UPLOAD}`,
        };
      }
    } catch {
      upload = { filename: attachment.filename, status: 'uncertain', error: UNCERTAIN_UPLOAD };
    }
    const receipt = [...op.attachments];
    receipt[index] = upload;
    try {
      await save({ attachments: receipt });
    } catch (error) {
      logger.error('Transcript attachment receipt could not be saved', {
        sessionId, itemId: item.itemId, taskId: task.taskId, error: error instanceof Error ? error.name : 'Unknown error',
      });
      return result(op, 'partial', 'The task exists. Retry to check the recorded upload status after the current push ends.');
    }
  }

  if (op.attachments.some(a => a.status !== 'uploaded')) {
    const ready = op.attachments.some(a => a.status === 'pending' || a.status === 'failed');
    const message = ready ? 'The task exists. Some attachments still need attention.'
      : 'The task exists. Check the files listed below in ClickUp.';
    await save({ lease: null, error: message });
    return result(op, 'partial');
  }

  await save({ phase: 'complete', lease: null, error: null }, tx => {
    tx.set(fdb.collection('transcriptPushLog').doc(ref.id), {
      taskId: task.taskId, taskUrl: task.taskUrl, title: item.title, listKey, listName: task.listName,
      sessionId, itemId: item.itemId, pushedAt: Timestamp.now(), source: 'transcript', confidence: item.confidence,
    });
  });
  return result(op, 'complete');
}

export const pushTranscriptItems = onCall(
  { secrets: ['CLICKUP_API_TOKEN'], timeoutSeconds: TIMEOUT_SECONDS, memory: '1GiB' },
  async req => {
    requireOperator(req);
    const { sessionId, listKey, items } = parse(req.data);
    const token = process.env.CLICKUP_API_TOKEN;
    if (!token) throw new HttpsError('internal', 'Missing CLICKUP_API_TOKEN');
    const fdb = getFirestore();
    const allowCreate = await verifyTranscriptItems(fdb, req.auth!.uid, sessionId, items.map(item => item.itemId));
    const signal = AbortSignal.timeout(45_000);
    let destination: Promise<Destination | null> | undefined;
    const getDestination = () => destination ??= (async () => {
      const list = (await getClickUpListsMap())[listKey];
      if (!list?.clickupListId) return null;
      return {
        listId: list.clickupListId, listName: list.displayName ?? listKey, brand: list.brandId ?? 'internal',
        assignees: await resolveAssigneeIds(list.assigneeEmails ?? []),
      };
    })();
    let titles: ReturnType<typeof getOpenTaskTitles> | undefined;
    const getTitles = (listId: string) => titles ??= getOpenTaskTitles(listId, token, signal);
    const byTitle = new Map<string, Promise<unknown>>();
    const results = await Promise.all(items.map(item => {
      const key = normalizeTaskTitle(item.title);
      const previous = byTitle.get(key);
      const pending = (async () => {
        await previous;
        try {
          return await pushItem(fdb, req.auth!.uid, sessionId, listKey, item, token, signal, getDestination, getTitles, allowCreate);
        } catch (error) {
          logger.error('Transcript push could not checkpoint the operation', {
            sessionId, itemId: item.itemId, error: error instanceof Error ? error.name : 'Unknown error',
          });
          return {
            itemId: item.itemId, title: item.title, status: 'retry', attachments: [], taskId: null, taskUrl: null,
            message: 'The push could not save progress. Retry to check the recorded state.',
          } as const;
        }
      })();
      byTitle.set(key, pending);
      return pending;
    }));
    const created = results.filter(r => r.status === 'complete');
    return { results, created, count: created.length, failed: results.filter(r => r.status !== 'complete') };
  },
);
