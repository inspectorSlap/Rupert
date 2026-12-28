import type { ClaimSpec, JudgeResult } from './quality';
import type { FacetResult, FacetSpec } from './registry';

/** `failed` is tried again. `gave-up` is out of attempts: final, with its error kept. */
export type JudgeJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'gave-up';

export type JudgeKind = 'classifier' | 'draft' | 'spam' | 'chat' | 'facets';

export interface PlannedJudge {
  kind: JudgeKind;
  judgeSurfaceId: string;
  dimensionIds: string[];
  rubric?: string;
  claim?: ClaimSpec;
  facets?: FacetSpec[];
  ticketStatus?: string;
  question?: string;             // a chat's latest message, so a long tool result can't hide it
}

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
  verdictEventId: string;
  status: JudgeJobStatus;
  attempts: number;
}

export const judgeJobId = (subjectEventId: string, judgeSurfaceId: string): string =>
  `${subjectEventId}__${judgeSurfaceId}`;

interface QueuedState { status?: string; queuedAt?: { toMillis(): number } | null }

/** Writing a job starts it: when it is queued, newly or again. */
export function shouldDispatchJudge(before: QueuedState | null, after: QueuedState | null): boolean {
  if (after?.status !== 'queued') return false;
  return before?.status !== 'queued' || before.queuedAt?.toMillis() !== after.queuedAt?.toMillis();
}

export interface RetryState { status?: string; attempts?: number; leaseUntilMs?: number | null; queuedAtMs?: number | null }

/** What the sweep does with an unfinished job. A queued job whose dispatch was lost is written again. Pure. */
export function retryAction(job: RetryState, nowMs: number, max: number, dispatchGraceMs: number): 'requeue' | 'give-up' | 'leave' {
  if (job.status === 'running' && nowMs < (job.leaseUntilMs ?? 0)) return 'leave';
  if (job.status === 'queued') return nowMs - (job.queuedAtMs ?? 0) < dispatchGraceMs ? 'leave' : 'requeue';
  if (job.status !== 'failed' && job.status !== 'running') return 'leave';
  return (job.attempts ?? 0) < max ? 'requeue' : 'give-up';
}

export const pendingTag = (dimensionId: string): string => `judge.pending=${dimensionId}`;

export function verdictTags(job: Pick<JudgeJob, 'subjectEventId' | 'dimensionIds'>): string[] {
  return [
    `judge.subject-event=${job.subjectEventId}`,
    ...job.dimensionIds.map((d) => `judge.verdict-linked=${d}`),
  ];
}

const present = (o: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, string>;

export type PassMarks = Record<string, number>;

export function passMarksFor(contract: unknown, job: Pick<JudgeJob, 'subjectSurfaceId' | 'dimensionIds'>): PassMarks {
  const surfaces: any[] = Array.isArray((contract as { surfaces?: unknown } | null)?.surfaces) ? (contract as { surfaces: any[] }).surfaces : [];
  const surface = surfaces.find((s) => s?.id === job.subjectSurfaceId);
  if (!surface) throw new Error(`${job.subjectSurfaceId} is not in the published contract`);
  return Object.fromEntries(job.dimensionIds.map((id) => {
    const t = (Array.isArray(surface.dimensions) ? surface.dimensions : []).find((d: any) => d?.id === id)?.passThreshold;
    if (typeof t !== 'number') throw new Error(`${job.subjectSurfaceId} ${id} declares no pass threshold in the contract`);
    return [id, t];
  }));
}

function markOf(marks: PassMarks, dimensionId: string): number {
  const t = marks[dimensionId];
  if (typeof t !== 'number') throw new Error(`no pass threshold for ${dimensionId}`);
  return t;
}

export function verdictOutcome(job: JudgeJob, result: JudgeResult, marks: PassMarks) {
  const score = result.score as number;
  const mark = markOf(marks, job.dimensionIds[0]);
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
      ...(result.claim ? { claim: result.claim } : {}),
      judge: present({ rubricHash: result.rubricHash, contextScope: result.contextScope, model: result.servedModel, groundingCaps: result.groundingCaps }),
    }],
  };
}

export function facetOutcome(job: JudgeJob, results: FacetResult[], marks: PassMarks) {
  return {
    eventId: job.verdictEventId,
    cohortTags: verdictTags({ ...job, dimensionIds: results.map((r) => r.dimensionId) }),
    dimensions: results.map((f) => ({
      dimensionId: f.dimensionId,
      passed: f.score >= markOf(marks, f.dimensionId),
      score: f.score,
      expected: `>=${markOf(marks, f.dimensionId)} (the contract's pass threshold)`,
      actual: f.score.toFixed(2),
      ...(f.rationale ? { rationale: f.rationale } : {}),
      judge: present({
        rubricHash: f.rubricHash, contextScope: f.contextScope, groundingCaps: f.groundingCaps,
        rubricSource: 'facet', rubricFacet: f.dimensionId, model: f.servedModel,
      }),
    })),
  };
}
