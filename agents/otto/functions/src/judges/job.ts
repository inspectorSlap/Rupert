// ─── A judge job: one async verdict owed to one subject event ───────────────────────────────────
// Life's judges/job.ts, for Otto. The producer answers first. Its event carries
// `judge.pending=<dimensionId>`, and a job holds what the judge needs to score it later. The verdict
// lands as the judge surface's own event, linked to the subject by id (`judge.subject-event` +
// `judge.verdict-linked`). Pure: no Firestore, no lens.

import type { JudgeImageManifest } from './images';
import type { JudgeResult } from './skin-judge';

export type JudgeJobStatus = 'preparing' | 'queued' | 'running' | 'done' | 'failed' | 'abandoned';

/** A verdict a producer call owes. */
export interface PlannedJudge {
  kind: 'quality';
  judgeSurfaceId: string;
  dimensionIds: string[];        // the subject's dimensions this verdict links to
  rubric: string;
}

/** The job as enqueued; the queue adds the ids and the lifecycle fields. */
export interface JudgeJobInput extends PlannedJudge {
  subjectEventId: string;
  subjectSurfaceId: string;
  correlationId: string;
  runMode: string;
  surfaceSystem: string;
  surfaceInput: string;          // images redacted; the real ones are in judge_images (judges/images.ts)
  output: string;
  groundingFacts: string;
}

export interface JudgeJob extends JudgeJobInput {
  verdictEventId: string;   // minted at enqueue, so a retry lands on the same event (keep-first)
  imageCount: number;       // how many images this judge must see
  status: JudgeJobStatus;
  attempts: number;
  imageManifest?: JudgeImageManifest[];
  contextStored?: boolean;
}

export type JudgeContext = Pick<JudgeJobInput, 'rubric' | 'surfaceSystem' | 'surfaceInput' | 'output' | 'groundingFacts'>;
export type StoredJudgeJob = Omit<JudgeJob, keyof JudgeContext> & Partial<JudgeContext>;

export const judgeJobId = (subjectEventId: string, judgeSurfaceId: string): string =>
  `${subjectEventId}__${judgeSurfaceId}`;

type DispatchState = { status?: string; dispatchGeneration?: number };

export function shouldDispatchJudge(before: DispatchState | null, after: DispatchState | null): boolean {
  return after?.status === 'queued' && (
    before?.status !== 'queued' || (before.dispatchGeneration ?? 0) !== (after.dispatchGeneration ?? 0)
  );
}

export const pendingTag = (dimensionId: string): string => `judge.pending=${dimensionId}`;

/** The C-21 link from a verdict back to its subject. */
export function verdictTags(job: Pick<JudgeJob, 'subjectEventId' | 'dimensionIds'>): string[] {
  return [
    `judge.subject-event=${job.subjectEventId}`,
    ...job.dimensionIds.map((d) => `judge.verdict-linked=${d}`),
  ];
}

const present = (o: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, string>;

/** The pass threshold the published contract declares for one dimension of one surface. Otto holds no mark
 *  of its own: a contract without one throws, so the job fails and retries. */
export function contractPassMark(contract: unknown, surfaceId: string, dimensionId: string): number {
  const surfaces = (contract as { surfaces?: unknown } | null)?.surfaces;
  const surface = Array.isArray(surfaces) ? surfaces.find((s) => s?.id === surfaceId) : undefined;
  const dimensions = surface?.dimensions;
  const dimension = Array.isArray(dimensions) ? dimensions.find((d) => d?.id === dimensionId) : undefined;
  const mark = dimension?.passThreshold;
  if (typeof mark !== 'number' || !Number.isFinite(mark)) {
    throw new Error(`the published contract has no pass threshold for ${surfaceId} ${dimensionId}`);
  }
  return mark;
}

/** The verdict event: the subject's dimension, passing at the contract's threshold for it. */
export function verdictOutcome(job: JudgeJob, result: JudgeResult, mark: number) {
  const score = result.score as number;
  return {
    eventId: job.verdictEventId,
    cohortTags: verdictTags(job),
    dimensions: [{
      dimensionId: job.dimensionIds[0],
      passed: score >= mark,
      score,
      expected: `>=${mark} (the contract's pass threshold)`,
      actual: score.toFixed(2),
      ...(result.rationale ? { rationale: result.rationale } : {}),
      judge: present({ rubricHash: result.rubricHash, contextScope: result.contextScope, model: result.servedModel }),
    }],
  };
}
