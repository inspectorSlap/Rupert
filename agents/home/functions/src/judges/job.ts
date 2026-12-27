// ─── A judge job: one async verdict owed to one subject event ───────────────────────────────────
// Ported from RupertLife functions/src/judges/job.ts. The producer answers first. Its event carries
// `judge.pending=<dimensionId>`, and a job holds what the judge needs to score it later. The verdict lands as the judge
// surface's own event, linked to the subject by id. Pure: no Firestore, no lens.
import type { JudgeResult } from './quality';

/** `failed` is tried again. `gave-up` is out of attempts: final, with its error kept. */
export type JudgeJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'gave-up';

/** A verdict a producer call owes. */
export interface PlannedJudge {
  judgeSurfaceId: string;
  dimensionIds: string[];        // the subject's dimensions this verdict links to
  rubric: string;
  rubricFile: string;
}

/** The job as enqueued; the queue adds the ids and the lifecycle fields. */
export interface JudgeJobInput extends PlannedJudge {
  subjectEventId: string;
  subjectSurfaceId: string;
  correlationId: string;
  runMode: string;
  surfaceSystem: string;
  surfaceInput: string;
  output: string;
  groundingFacts: string;
}

export interface JudgeJob extends JudgeJobInput {
  verdictEventId: string;        // minted at enqueue, so a retry lands on the same event (keep-first)
  status: JudgeJobStatus;
  attempts: number;
}

export const judgeJobId = (subjectEventId: string, judgeSurfaceId: string): string => `${subjectEventId}__${judgeSurfaceId}`;
export const pendingTag = (dimensionId: string): string => `judge.pending=${dimensionId}`;

/** The link from a verdict back to its subject. */
export function verdictTags(job: Pick<JudgeJob, 'subjectEventId' | 'dimensionIds'>): string[] {
  return [`judge.subject-event=${job.subjectEventId}`, ...job.dimensionIds.map((d) => `judge.verdict-linked=${d}`)];
}

/** The pass threshold the published contract declares for one dimension of one surface. RupertHome holds no mark of its
 *  own: a contract without one throws, so the job fails and retries. */
export function contractPassMark(contract: unknown, surfaceId: string, dimensionId: string): number {
  const surfaces = (contract as { surfaces?: unknown } | null)?.surfaces;
  const surface = Array.isArray(surfaces) ? surfaces.find((s) => s?.id === surfaceId) : undefined;
  const dimension = Array.isArray(surface?.dimensions) ? surface.dimensions.find((d: { id?: unknown }) => d?.id === dimensionId) : undefined;
  const mark = dimension?.passThreshold;
  if (typeof mark !== 'number' || !Number.isFinite(mark)) throw new Error(`the published contract has no pass threshold for ${surfaceId} ${dimensionId}`);
  return mark;
}

const present = (o: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, string>;

/** The verdict event: the subject's dimension, passing at the contract's threshold for it. */
export function verdictOutcome(job: JudgeJob, result: JudgeResult & { score: number }, mark: number) {
  return {
    eventId: job.verdictEventId,
    cohortTags: verdictTags(job),
    substrateColumns: { rubric_file: job.rubricFile },
    dimensions: [{
      dimensionId: job.dimensionIds[0],
      passed: result.score >= mark,
      score: result.score,
      expected: `>=${mark} (the contract's pass threshold)`,
      actual: result.score.toFixed(2),
      ...(result.rationale ? { rationale: result.rationale } : {}),
      judge: present({ rubricHash: result.rubricHash, contextScope: result.contextScope, model: result.servedModel }),
    }],
  };
}

export interface RetryState { status?: string; attempts?: number; leaseUntilMs?: number | null; queuedAtMs?: number | null }

/** What the sweep does with an unfinished job. A queued job whose dispatch was lost is written again. Pure. */
export function retryAction(job: RetryState, nowMs: number, max: number, dispatchGraceMs: number): 'requeue' | 'give-up' | 'leave' {
  if (job.status === 'running' && nowMs < (job.leaseUntilMs ?? 0)) return 'leave';
  if (job.status === 'queued') return nowMs - (job.queuedAtMs ?? 0) < dispatchGraceMs ? 'leave' : 'requeue';
  if (job.status !== 'failed' && job.status !== 'running') return 'leave';
  return (job.attempts ?? 0) < max ? 'requeue' : 'give-up';
}
