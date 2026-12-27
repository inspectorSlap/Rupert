// A judge job: one verdict owed to one recorded answer. The answer goes out first. Its lens event carries
// `judge.pending=<dimensionId>`, and the verdict lands later as the judge surface's own event, linked by id.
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

/** Fit a prompt in `max` characters by dropping its middle: the start and the most recent part are what a judge reads. */
export function keepEnds(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max / 2)}\n…[${s.length - max} characters of the middle omitted]…\n${s.slice(-max / 2)}`;
}

export const judgeJobId = (subjectEventId: string, judgeSurfaceId: string): string => `${subjectEventId}__${judgeSurfaceId}`;
export const pendingTag = (dimensionId: string): string => `judge.pending=${dimensionId}`;

/** The link from a verdict back to its subject. */
export function verdictTags(job: Pick<JudgeJob, 'subjectEventId' | 'dimensionIds'>): string[] {
  return [`judge.subject-event=${job.subjectEventId}`, ...job.dimensionIds.map((d) => `judge.verdict-linked=${d}`)];
}

/** The pass mark lives in the published contract, nowhere else. Without one the job fails and retries. */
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
