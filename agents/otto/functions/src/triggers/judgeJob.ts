import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { REGION, SECRETS } from '../lib/runtime';
import { COLLECTIONS } from '../lib/types';
import { shouldDispatchJudge } from '../judges/job';
import { JudgeEvidenceError } from '../judges/images';
import { JUDGE_TIMEOUT_S, claimJudgeJob, hasJudgeOwnership, settleJudgeJob } from '../judges/queue';
import { runJudgeJob } from '../judges/worker';

const REASON_MAX = 300;

/**
 * A judge job: the verdict for a skin that has already been composed (judges/queue.ts). The write is
 * the dispatch; a retry is the sweep setting a failed job back to 'queued'.
 */
export const judgeJobWorker = onDocumentWritten(
  {
    document: `${COLLECTIONS.judgeJobs}/{id}`,
    region: REGION,
    timeoutSeconds: JUDGE_TIMEOUT_S,
    memory: '512MiB', // the image is held in memory while it is sent
    secrets: [SECRETS.lens],
  },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() ?? null : null;
    const after = event.data?.after?.exists ? event.data.after.data() ?? null : null;
    if (!shouldDispatchJudge(before, after)) return;
    const id = event.params.id;
    const job = await claimJudgeJob(id, after?.dispatchGeneration ?? 0);
    if (!job) return;
    let verdict: Awaited<ReturnType<typeof runJudgeJob>>;
    try {
      verdict = await runJudgeJob(job, id, undefined, async () => {
        if (!await hasJudgeOwnership(id, job.attemptId)) throw new Error('Judge attempt is no longer current.');
      });
    } catch (err) {
      const permanent = err instanceof JudgeEvidenceError;
      // Keep the reason: the job (server-only) and the log say what failed, truncated.
      const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, REASON_MAX);
      const settled = await settleJudgeJob(id, job.attemptId, {
        ok: false, permanent,
        error: permanent ? 'Judge context or image evidence is missing or invalid.' : `Judge scoring or reporting failed: ${reason}`,
      });
      if (settled) logger.error('judge job attempt failed', { id, attempt: job.attempts, permanent, reason });
      else logger.warn('judge job failure not recorded: the attempt was no longer current', { id, attempt: job.attempts, reason });
      return;
    }
    if (!await settleJudgeJob(id, job.attemptId, { ok: true, ...verdict })) {
      logger.warn('judge verdict not recorded: the attempt was no longer current', { id, attempt: job.attempts });
    }
  },
);
