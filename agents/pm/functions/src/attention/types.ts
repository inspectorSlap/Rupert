import type { NeedleType, Severity, ResolutionState, NewFinding } from './schema';

export interface ClassRow {
  id:          string;
  threadId:    string;
  messageId:   string;
  subject:     string;
  fromEmail:   string;
  fromName:    string;
  brand:       string;
  action:      string;
  urgencyTier: string | null;
  reasoning:   string;
  taskId:      string | null;
  taskUrl:     string | null;
  atMs:        number;
}

export interface SweepContext {
  now:                 Date;
  windowDate:          string;
  windowStartMs:       number;
  lookaheadDays:       number;
  graceHours:          number;
  candidateCap:        number;
  devTeamAddresses:    string[];
  model:               string;
  recentClassifications: ClassRow[];
}

export interface Resolution {
  state:     ResolutionState;
  detail?:   string;
  expected?: string;
}

export interface AttentionCandidate {
  id:              string;
  dedupKey:        string;
  seenKey?:        string;
  selectionReason: string;
  defaultNeedleType: NeedleType;

  subject?:     string;
  senderEmail?: string;
  brandId?:     string;
  when?:        string | null;
  threadId?:    string;
  messageId?:   string;
  eventId?:     string;
  taskId?:      string;
  links?:       { thread?: string; ticket?: string; event?: string };

  resolution:   Resolution;

  system: string;
  user:   string;
}

export interface NeedleVerdict {
  isNeedle:    boolean;
  needleType?: NeedleType;
  category?:   string;
  severity?:   Severity;
  confidence:  number;
  evidence:    string;
}

export interface Detector {
  id:        string;
  intent:    string;
  surfaceId: string;
  selectCandidates(ctx: SweepContext): Promise<AttentionCandidate[]>;
  judge(c: AttentionCandidate, model: string): Promise<{ verdict: NeedleVerdict; correlationId: string }>;
  verdictToFinding(c: AttentionCandidate, v: NeedleVerdict, correlationId: string, windowDate: string): NewFinding;
}
