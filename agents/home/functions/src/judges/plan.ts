// ─── Which verdicts a producer call owes ────────────────────────────────────────────────────────
// Read by lensCall before it reports the subject, so the event can say what is pending. A call owes one verdict per rubric
// its call site passed. A turn with no judgeable output (no text, or the output tool wasn't called) owes none. Pure.
import { extractJudgeableOutput, fullRubricHash } from './quality';
import type { PlannedJudge } from './job';
import type { JudgeRubric } from './rubric';

export interface PlanInput {
  surfaceId: string;
  content: unknown[];
  rubrics: readonly JudgeRubric[];
  outputTool?: string;
}

export interface JudgePlan {
  output: string;
  judges: PlannedJudge[];
  subjectColumns: Record<string, string>;
}

export function planJudges(p: PlanInput): JudgePlan {
  if (!p.rubrics.length) return { output: '', judges: [], subjectColumns: {} };
  // Which rubric would score this turn, on the subject even when the turn owes no verdict.
  const subjectColumns = Object.fromEntries(p.rubrics.map((r) => [`prompt_versions.${r.dimensionId}`, fullRubricHash(r.text).slice(0, 16)]));
  const output = extractJudgeableOutput(p.content, p.outputTool ? 'tool' : 'text', p.outputTool);
  if (!output) return { output: '', judges: [], subjectColumns };
  return {
    output, subjectColumns,
    judges: p.rubrics.map((r) => ({ judgeSurfaceId: r.judgeSurfaceId, dimensionIds: [r.dimensionId], rubric: r.text, rubricFile: r.file })),
  };
}
