// One file per judge, judges/rubrics/<judge surface>.ts, holding RUBRIC and the JUDGE made from it.
export interface JudgeRubric {
  /** `life.<surface>.<dimension>-v<n>`: the second dot means judge. */
  judgeSurfaceId: string;
  /** The surface this judge scores. A judge is never shared. */
  judges: string;
  /** The dimension of that surface the verdict lands on. Its pass mark is in the contract. */
  dimensionId: string;
  text: string;
  /** Where the text is, for the verdict's `rubric_file` column. */
  file: string;
}

export const judgeRubric = (r: Omit<JudgeRubric, 'file'>): JudgeRubric => ({ ...r, file: `agents/life/src/judges/rubrics/${r.judgeSurfaceId}.ts#RUBRIC` });
