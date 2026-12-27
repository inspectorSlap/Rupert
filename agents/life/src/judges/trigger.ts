import * as logger from 'firebase-functions/logger';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { ALL_SECRETS, RUNTIME_OPTIONS } from '../config';
import { COL } from '../firestore/collections';
import { claimJudgeJob, JUDGE_TIMEOUT_S, settleJudgeJob } from './queue';
import type { JudgeJob } from './job';
import { runJudgeJob } from './worker';

/** Judges need a lens. Without one, no verdict is owed, so there is no worker and nothing to retry. */
export const usesLens = (): boolean => process.env.RUPERT_LIFE_MODEL === 'lens';

type JudgeWorker = (job: JudgeJob) => Promise<{ score: number }>;
let score: JudgeWorker = runJudgeJob;
/** An installation's own scoring, for a model binding that queues jobs only it can read. */
export function bindJudgeWorker(own: JudgeWorker): void { score = own; }

/** Writing a job starts it: when it is queued, newly or again. */
export const judgeJobWorker = !usesLens() ? undefined : onDocumentWritten(
  { document: `${COL.judge_jobs}/{id}`, ...RUNTIME_OPTIONS, timeoutSeconds: JUDGE_TIMEOUT_S, secrets: [...ALL_SECRETS] },
  async (event) => {
    const before = event.data?.before;
    const after = event.data?.after;
    if (after?.get('status') !== 'queued') return;
    if (before?.get('status') === 'queued' && before.get('queuedAt')?.isEqual(after.get('queuedAt'))) return;
    const id = event.params.id;
    const job = await claimJudgeJob(id);
    if (!job) return;
    try {
      await settleJudgeJob(id, job.attemptId, { ok: true, ...(await score(job)) });
    } catch (err: any) {
      const error = String(err?.message ?? err);
      logger.error('judge job attempt failed', { id, attempt: job.attempts, error: error.slice(0, 300) });
      await settleJudgeJob(id, job.attemptId, { ok: false, error });
    }
  },
);
