import { getTaskFull, getManyTasksFull, ManyResult } from './task-detail';
import { queryClickupTasks, QueryFilter } from './bulk';
import * as logger from 'firebase-functions/logger';

export interface PmClickUpQueryRequest {
  type: 'getTaskFull' | 'getManyTasksFull' | 'queryTasks';
  task?:  string;
  tasks?: string[];
  filter?: QueryFilter;
  concurrency?: number;
}

export interface PmClickUpQueryResponse {
  ok:              boolean;
  type:            string;
  data?:           unknown;
  errors?:         Array<{ item: string; error: string }>;
  substrate: {
    query_type:           string;
    match_count:          number;
    live_fetch_triggered: 'true' | 'false';
  };
  durationMs:      number;
  error?:          string;
}

export async function handlePmClickUpQuery(
  body: PmClickUpQueryRequest,
): Promise<PmClickUpQueryResponse> {
  const startedAt = Date.now();
  const type = body?.type;

  if (!type) {
    return {
      ok:         false,
      type:       'unknown',
      error:      'Missing `type` in request body. Expected one of: getTaskFull | getManyTasksFull | queryTasks.',
      substrate:  { query_type: 'unknown', match_count: 0, live_fetch_triggered: 'false' },
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    if (type === 'getTaskFull') {
      const task = String(body.task ?? '').trim();
      if (!task) throw new Error('getTaskFull requires `task` (ID or URL)');
      const data = await getTaskFull(task);
      return {
        ok:         true,
        type,
        data,
        substrate:  { query_type: type, match_count: 1, live_fetch_triggered: 'true' },
        durationMs: Date.now() - startedAt,
      };
    }

    if (type === 'getManyTasksFull') {
      const tasks = Array.isArray(body.tasks)
        ? body.tasks.map(t => String(t ?? '').trim()).filter(Boolean)
        : [];
      if (!tasks.length) throw new Error('getManyTasksFull requires non-empty `tasks` array');
      const results: ManyResult[] = await getManyTasksFull(tasks, body.concurrency ?? 6);
      const okResults    = results.filter((r): r is Extract<ManyResult, { detail: any }> => 'detail' in r);
      const errorResults = results.filter((r): r is Extract<ManyResult, { error: string }> => 'error' in r);
      return {
        ok:         true,
        type,
        data:       okResults,
        errors:     errorResults.map(e => ({ item: e.taskIdOrUrl, error: e.error })),
        substrate:  {
          query_type:           type,
          match_count:          okResults.length,
          live_fetch_triggered: 'true',
        },
        durationMs: Date.now() - startedAt,
      };
    }

    if (type === 'queryTasks') {
      const filter = (body.filter ?? {}) as QueryFilter;
      const data = await queryClickupTasks(filter);
      return {
        ok:         true,
        type,
        data,
        substrate:  {
          query_type:           type,
          match_count:          data.matchedCount,
          live_fetch_triggered: 'false',
        },
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok:         false,
      type,
      error:      `Unknown query type: ${type}`,
      substrate:  { query_type: type, match_count: 0, live_fetch_triggered: 'false' },
      durationMs: Date.now() - startedAt,
    };
  } catch (err: any) {
    logger.error('CLICKUP_QUERY failed', { type, err: err?.message });
    return {
      ok:         false,
      type,
      error:      err?.message ?? String(err),
      substrate:  { query_type: type, match_count: 0, live_fetch_triggered: 'false' },
      durationMs: Date.now() - startedAt,
    };
  }
}
