// Which Life surfaces are judged, and by what. A judge needs a lens: it stores the answer, the verdict and the link.
import { JUDGE as CHAT } from './rubrics/life.chat-response.quality-v1';
import { JUDGE as BRIEF } from './rubrics/life.morning-brief.quality-v1';
import type { JudgeRubric } from './rubric';

export interface SurfaceJudges {
  rubrics: readonly JudgeRubric[];
  /** The tool whose input is the output to judge. Without one, the judged output is the final text. */
  outputTool?: string;
}

const judged = new Map<string, SurfaceJudges>([
  ['life.chat-response-v1', { rubrics: [CHAT] }],
  ['life.morning-brief-v3', { rubrics: [BRIEF], outputTool: 'write_card' }],
]);

export const judgesFor = (surfaceId: string): SurfaceJudges | undefined => judged.get(surfaceId);

/** An installation's own rubrics for one surface, in place of the generic ones. No rubrics turns judging off there.
 *  The contract must declare each judge surface and a pass mark for its dimension. */
export function bindJudges(surfaceId: string, judges: SurfaceJudges): void {
  for (const r of judges.rubrics) if (r.judges !== surfaceId) throw new Error(`${r.judgeSurfaceId} judges ${r.judges}, not ${surfaceId}`);
  judged.set(surfaceId, judges);
}
