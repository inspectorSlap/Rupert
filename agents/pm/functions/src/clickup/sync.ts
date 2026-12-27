import * as logger from 'firebase-functions/logger';
import { getClickUpListsMap } from '../firestore/db';
import { getConfig } from '../firestore/config';
import { db, admin } from '../firestore/admin';
import { runCatchUp, type CatchUpTask } from './catchup';

interface ClickUpApiTask {
  id:         string;
  name:       string;
  status:     { status: string; color: string };
  list:       { id: string; name: string };
  assignees:  { username?: string; email?: string }[];
  due_date:   string | null;
  priority:   { priority: string } | null;
  url:        string;
  date_updated: string;
  date_created: string | null;
  date_closed:  string | null;
  tags?:      { name?: string }[];
}

const CATCHUP_RECENCY_DAYS = 7;
const CATCHUP_CAP = 10;

export async function syncAllClickUpTasks(): Promise<{ synced: number; failed: number; draftsRecovered: number }> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  let synced = 0, failed = 0;
  const fetched: CatchUpTask[] = [];
  let batch = db.batch();
  let batchCount = 0;

  const listsMap = await getClickUpListsMap();
  for (const [listKey, listDoc] of Object.entries(listsMap)) {
    const listId = listDoc.clickupListId;
    if (!listId) {
      logger.warn(`No list ID for ${listKey}, skipping`);
      continue;
    }

    try {
      const tasks = await fetchAllTasksFromList(listId, listKey, token);
      logger.info(`Fetched ${tasks.length} tasks from ${listKey}`);

      for (const task of tasks) {
        const ref = db.collection('clickupTasks').doc(task.id);

        const linked = await db.collection('classifications')
          .where('taskId', '==', task.id)
          .limit(1)
          .get();

        const linkData = linked.empty ? {} : {
          classificationId: linked.docs[0].id,
          messageId:        linked.docs[0].data().messageId ?? null,
        };

        batch.set(ref, {
          taskId:      task.id,
          taskName:    task.name,
          status:      task.status?.status  ?? 'unknown',
          statusColor: task.status?.color   ?? '#cccccc',
          listId:      task.list?.id        ?? listId,
          listName:    listDoc.displayName ?? task.list?.name ?? listKey,
          listKey,
          assignees:   task.assignees.map(a => a.username ?? a.email ?? '').filter(Boolean),
          dueDate:     task.due_date        ?? null,
          priority:    task.priority?.priority ?? null,
          dateCreated: task.date_created    ?? null,
          dateClosed:  task.date_closed     ?? null,
          taskUrl:     task.url,
          lastUpdated: admin.firestore.Timestamp.now(),
          rupertCreated: !linked.empty,
          ...linkData,
        }, { merge: true });

        fetched.push({
          id: task.id, name: task.name, status: task.status,
          list: task.list, tags: task.tags, date_closed: task.date_closed,
        });

        batchCount++;
        synced++;

        if (batchCount >= 400) {
          await batch.commit();
          batch      = db.batch();
          batchCount = 0;
        }
      }
    } catch (err: any) {
      logger.error(`Failed to sync list ${listKey}`, { err: err.message });
      failed++;
    }
  }

  if (batchCount > 0) await batch.commit();

  let draftsRecovered = 0;
  try {
    const cfg = await getConfig();
    if (cfg.draftCatchUpEnabled !== false) {
      const outcomes = await runCatchUp(fetched, { recencyDays: CATCHUP_RECENCY_DAYS, cap: CATCHUP_CAP, dryRun: false });
      draftsRecovered = outcomes.filter(o => o.fired).length;
    }
  } catch (err: any) {
    logger.error('Draft catch-up pass failed (sync itself succeeded)', { err: err?.message });
  }

  logger.info('ClickUp full sync complete', { synced, failed, draftsRecovered });
  return { synced, failed, draftsRecovered };
}

export async function catchUpOverAllLists(
  opts: { recencyDays: number | null; cap: number; dryRun: boolean },
): Promise<Awaited<ReturnType<typeof runCatchUp>>> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const listsMap = await getClickUpListsMap();
  const fetched: CatchUpTask[] = [];
  for (const [listKey, listDoc] of Object.entries(listsMap)) {
    const listId = listDoc.clickupListId;
    if (!listId) continue;
    try {
      const tasks = await fetchAllTasksFromList(listId, listKey, token);
      for (const t of tasks) {
        fetched.push({ id: t.id, name: t.name, status: t.status, list: t.list, tags: t.tags, date_closed: t.date_closed });
      }
    } catch (err: any) {
      logger.warn(`catchUpOverAllLists: failed to fetch ${listKey}`, { err: err.message });
    }
  }
  return runCatchUp(fetched, { ...opts, forceDraft: true });
}

async function fetchAllTasksFromList(
  listId: string,
  listKey: string,
  token: string
): Promise<ClickUpApiTask[]> {
  const tasks: ClickUpApiTask[] = [];
  let page = 0;

  while (true) {
    const url = new URL(`https://api.clickup.com/api/v2/list/${listId}/task`);
    url.searchParams.set('include_closed', 'true');
    url.searchParams.set('subtasks',       'true');
    url.searchParams.set('page',           String(page));

    const res = await fetch(url.toString(), {
      headers: { Authorization: token },
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`ClickUp API error ${res.status} for list ${listKey}: ${text.slice(0, 200)}`);
    }

    const data = await res.json() as { tasks: ClickUpApiTask[]; last_page?: boolean };
    tasks.push(...(data.tasks ?? []));

    if (data.last_page || !data.tasks?.length) break;
    page++;
  }

  return tasks;
}
