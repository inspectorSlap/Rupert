// Which verdicts an answer owes. None for a turn that only calls tools or skips the judged tool, nor for a chat draft,
// which is thrown away and written again on the stronger model.
import type { PlannedJudge } from './job';
import { extractJudgeableOutput, fullRubricHash } from './quality';
import { judgesFor } from './registry';

export interface JudgePlan { output: string; judges: PlannedJudge[]; subjectColumns: Record<string, string> }

export const NO_JUDGES: JudgePlan = { output: '', judges: [], subjectColumns: {} };

export function planJudges(surfaceId: string, content: unknown[], substrate: Record<string, unknown> = {}): JudgePlan {
  const { rubrics, outputTool } = judgesFor(surfaceId) ?? { rubrics: [] };
  if (!rubrics.length) return NO_JUDGES;
  const subjectColumns = Object.fromEntries(rubrics.map((r) => [`prompt_versions.${r.dimensionId}`, fullRubricHash(r.text).slice(0, 16)]));
  const output = extractJudgeableOutput(content as any[], outputTool ? 'tool' : 'text', outputTool);
  if (!output || substrate['chat.draft'] === 'true') return { ...NO_JUDGES, subjectColumns };
  return {
    output, subjectColumns,
    judges: rubrics.map((r) => ({ judgeSurfaceId: r.judgeSurfaceId, dimensionIds: [r.dimensionId], rubric: r.text, rubricFile: r.file })),
  };
}
