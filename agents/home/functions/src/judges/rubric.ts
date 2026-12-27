// ─── A judge's rubric, as its producer hands it to lensCall ──────────────────────────────────────
// The swarm's format. One file per judge,
// judges/rubrics/<judge surface>.ts, exporting JUDGE (made with judgeRubric) and the RUBRIC constant it is made of. The
// producer's call site imports its own judges and passes them to lensCall (`rubrics`), so nothing on the shared call path
// imports a rubric and an edit to one reaches only its own producer. test/judge-rubric-files.test.ts holds the format.

export const RUBRICS_DIR = 'agents/home/functions/src/judges/rubrics';

export interface JudgeRubric {
  /** `home.<surface>.<dimension>-v<n>`: the second dot means judge. */
  judgeSurfaceId: string;
  /** The producer surface this judge scores: `home.<surface>-v<n>`. A judge is never shared. */
  judges: string;
  /** The producer's contract dimension the verdict lands on. Its passThreshold lives in the contract, nowhere else. */
  dimensionId: string;
  text: string;
  /** Where the text is declared, `path#NAME`: the verdict's `rubric_file` column. */
  file: string;
}

export function judgeRubric(r: Omit<JudgeRubric, 'file'>): JudgeRubric {
  return { ...r, file: `${RUBRICS_DIR}/${r.judgeSurfaceId}.ts#RUBRIC` };
}
