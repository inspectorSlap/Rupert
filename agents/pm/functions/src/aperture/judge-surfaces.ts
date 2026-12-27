const QUALITY_JUDGE_SURFACE: Record<string, string> = {
  'pm.classifier-v1':     'pm.classifier.quality-v1',
  'pm.draft-voice-v1':    'pm.draft-voice.quality-v1',
  'pm.spam-filter-v1':    'pm.spam-filter.quality-v1',
  'pm.gchat-chat-v1':     'pm.gchat-chat.quality-v1',
  'pm.dashboard-chat-v1': 'pm.dashboard-chat.quality-v1',
};

const FACET_JUDGE_SURFACE: Record<string, string> = {
  'pm.scheduling-v1': 'pm.scheduling.facets-v1',
};

export function qualityJudgeSurface(subjectSurfaceId: string): string {
  const surface = QUALITY_JUDGE_SURFACE[subjectSurfaceId];
  if (!surface) throw new Error(`no quality judge surface for ${subjectSurfaceId}`);
  return surface;
}

export function facetJudgeSurface(subjectSurfaceId: string): string {
  const surface = FACET_JUDGE_SURFACE[subjectSurfaceId];
  if (!surface) throw new Error(`no facet judge surface for ${subjectSurfaceId}`);
  return surface;
}
