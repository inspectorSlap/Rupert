import * as logger from 'firebase-functions/logger';
import { sendCommand } from '../exchange/se-client';

const PM_CLICKUP_FETCH_TIMEOUT_MS = 45_000;

export interface PmClickUpQueryRequest {
  type: 'getTaskFull' | 'getManyTasksFull' | 'queryTasks';
  task?:        string;
  tasks?:       string[];
  filter?:      Record<string, unknown>;
  concurrency?: number;
}

export interface PmClickUpQueryResponse {
  ok:         boolean;
  type:       string;
  data?:      unknown;
  errors?:    Array<{ item: string; error: string }>;
  substrate:  {
    query_type:           string;
    match_count:          number;
    live_fetch_triggered: 'true' | 'false';
  };
  durationMs: number;
  error?:     string;
}

export async function pmClickUpQuery(
  req: PmClickUpQueryRequest,
): Promise<PmClickUpQueryResponse> {
  const started = Date.now();
  try {
    const { reply, commandId } = await sendCommand<PmClickUpQueryResponse>('CLICKUP_QUERY', req as unknown as Record<string, unknown>, { to: 'rupert-pm', timeoutMs: PM_CLICKUP_FETCH_TIMEOUT_MS });
    if (!reply) throw new Error(`CLICKUP_QUERY ${commandId}: PM sent no reply`);
    logger.info('pmClickUpQuery: success', { type: req.type, matchCount: reply.substrate?.match_count, durationMs: Date.now() - started, commandId });
    return reply;
  } catch (err: any) {
    logger.warn('pmClickUpQuery: failure', { type: req.type, err: err?.message ?? String(err), durationMs: Date.now() - started });
    throw err;
  }
}
