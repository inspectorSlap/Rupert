// ─── Which verdicts a producer call owes ────────────────────────────────────────────────────────
// Read by lensCall before it reports the subject, so the event can say what's pending. Only the skin
// composer is judged: it scores the compose_skin call against the image. A turn without that call owes
// no verdict.

import { createHash } from 'node:crypto';
import { extractJudgeableOutput } from './skin-judge';
import { RUBRIC as OTTO_SKIN_RUBRIC } from './rubrics/otto.skin-compose.quality-v1';
import type { PlannedJudge } from './job';

export const SKIN_JUDGE_SURFACE = 'otto.skin-compose.quality-v1';
export const SKIN_JUDGE_DIMENSION = 'skin_compose_judged';
const SKIN_OUTPUT_TOOL = 'compose_skin';

/** Which rubric would score this turn: the head swarmLLM stamped as prompt_versions.<dimension>. */
const RUBRIC_VERSION = createHash('sha256').update(OTTO_SKIN_RUBRIC, 'utf8').digest('hex').slice(0, 16);

export interface PlanInput {
  intent: string;
  content: any[];
}

export interface JudgePlan {
  output: string;
  judges: PlannedJudge[];
  subjectColumns: Record<string, string>;
}

export function planJudges(p: PlanInput): JudgePlan {
  if (p.intent !== 'otto-skin' || String(process.env.SWARM_JUDGE_DISABLED ?? '').toLowerCase() === 'true') {
    return { output: '', judges: [], subjectColumns: {} };
  }
  const subjectColumns = { [`prompt_versions.${SKIN_JUDGE_DIMENSION}`]: RUBRIC_VERSION };
  const output = extractJudgeableOutput(p.content, 'tool', SKIN_OUTPUT_TOOL);
  if (!output) return { output: '', judges: [], subjectColumns };
  return {
    output, subjectColumns,
    judges: [{ kind: 'quality', judgeSurfaceId: SKIN_JUDGE_SURFACE, dimensionIds: [SKIN_JUDGE_DIMENSION], rubric: OTTO_SKIN_RUBRIC }],
  };
}
