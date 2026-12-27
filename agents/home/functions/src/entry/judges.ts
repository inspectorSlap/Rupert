import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { scheduledJob } from '../platform/jobs';
import { logger } from 'firebase-functions/v2';
import { COL } from '../firestore/collections';
import { claimJudgeJob, JUDGE_TIMEOUT_S, settleJudgeJob, sweepJudgeJobs } from '../judges/queue';
import { runJudgeJob } from '../judges/worker';
import { REGION, SECRETS } from '../platform/runtime';

/** The write is the dispatch: a job that is queued, newly or again. */
export const judgeJobWorker = onDocumentWritten(
  { document: `${COL.judge_jobs}/{id}`, region: REGION, timeoutSeconds: JUDGE_TIMEOUT_S, secrets: [SECRETS.lens] },
  async (event) => {
    const before = event.data?.before;
    const after = event.data?.after;
    if (after?.get('status') !== 'queued') return;
    if (before?.get('status') === 'queued' && before.get('queuedAt')?.isEqual(after.get('queuedAt'))) return;
    const id = event.params.id;
    const job = await claimJudgeJob(id);
    if (!job) return;
    try {
      const { score } = await runJudgeJob(job);
      await settleJudgeJob(id, job.attemptId, { ok: true, score });
    } catch (err) {
      const error = (err as Error)?.message ?? String(err);
      logger.error('judge job attempt failed', { id, attempt: job.attempts, error: error.slice(0, 300) });
      await settleJudgeJob(id, job.attemptId, { ok: false, error });
    }
  },
);

export const judgeSweep = scheduledJob('judgeSweep', { schedule: 'every 15 minutes', region: REGION }, async () => { await sweepJudgeJobs(); });
