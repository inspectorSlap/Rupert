import { createHash } from 'node:crypto';

const API = 'https://api.clickup.com/api/v2';
const MAX_PAGES = 30;
const TASK_ID = /^[a-zA-Z0-9_-]{1,100}$/;
export const normalizeTaskTitle = (title: string) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
type Match = { id: string; name: string };

export async function getOpenTaskTitles(listId: string, token: string, signal: AbortSignal) {
  const titles = new Map<string, Match[]>();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await fetch(
      `${API}/list/${encodeURIComponent(listId)}/task?archived=false&include_closed=false&include_timl=true&page=${page}`,
      { headers: { Authorization: token }, signal, redirect: 'error' },
    );
    if (!response.ok) throw new Error('ClickUp task lookup rejected');
    const data = await response.json() as { tasks?: unknown[]; last_page?: boolean };
    if (!Array.isArray(data.tasks)) throw new Error('ClickUp task list is malformed');
    for (const raw of data.tasks) {
      const task = raw as Partial<Match> | null;
      if (typeof task?.name !== 'string' || typeof task.id !== 'string' || !TASK_ID.test(task.id)) {
        throw new Error('ClickUp task row is malformed');
      }
      const title = normalizeTaskTitle(task.name);
      const matches = titles.get(title) ?? [];
      matches.push({ id: task.id, name: task.name });
      titles.set(title, matches);
    }
    if (data.last_page === true || (data.last_page !== false && data.tasks.length < 100)) return titles;
  }
  throw new Error('ClickUp task list exceeds the duplicate check limit');
}

type Guard = {
  state: 'checking' | 'creating' | 'held' | 'saved' | 'released';
  owner: string;
  until: number;
  sessionId: string;
  taskIds?: string[];
};

export async function claimTranscriptTitle(
  db: FirebaseFirestore.Firestore, listId: string, title: string, sessionId: string,
  owner: string, until: number,
) {
  const key = createHash('sha256').update(JSON.stringify([listId, title])).digest('hex');
  const ref = db.collection('transcriptPushOperations').doc(`title_${key}`);
  return db.runTransaction(async tx => {
    const previous = (await tx.get(ref)).data() as Guard | undefined;
    if (previous?.state === 'held' || (previous?.state === 'creating' && previous.until <= Date.now())) {
      return { status: 'held' as const };
    }
    if ((previous?.state === 'checking' || previous?.state === 'creating') && previous.until > Date.now()) {
      return { status: 'busy' as const };
    }
    const sameSessionIds = previous?.state === 'saved' && previous.sessionId === sessionId ? previous.taskIds ?? [] : [];
    const recentMatch = previous?.state === 'saved' && previous.sessionId !== sessionId && previous.until > Date.now()
      ? previous.taskIds?.[0] : undefined;
    if (recentMatch) return { status: 'duplicate' as const, taskId: recentMatch };
    tx.set(ref, { state: 'checking', owner, until, sessionId, taskIds: sameSessionIds } satisfies Guard);
    return { status: 'claimed' as const, ref, sameSessionIds };
  });
}

type TitleRef = FirebaseFirestore.DocumentReference;
export async function verifyTitleOwnership(tx: FirebaseFirestore.Transaction, ref: TitleRef, owner: string) {
  const current = (await tx.get(ref)).data() as Guard | undefined;
  if (!current || current.owner !== owner || current.until <= Date.now()) throw new Error('Transcript title claim expired');
  return current;
}

export function updateTranscriptTitle(tx: FirebaseFirestore.Transaction, ref: TitleRef, guard: Guard, state: Guard['state'], taskId?: string) {
  const taskIds = taskId ? [taskId, ...guard.taskIds ?? []].slice(0, 100) : guard.taskIds ?? [];
  tx.set(ref, {
    ...guard, state, taskIds,
    ...(state === 'saved' && { until: Date.now() + 5 * 60_000 }),
  } satisfies Guard);
}
