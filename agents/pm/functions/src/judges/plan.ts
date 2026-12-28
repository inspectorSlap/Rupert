import { facetJudgeSurface, qualityJudgeSurface } from '../aperture/judge-surfaces';
import { extractExchangeToolInvocations } from './chat-columns';
import { extractChatResponseText, extractJudgeableOutput } from './quality';
import type { PlannedJudge } from './job';
import {
  CHAT_JUDGE_REGISTRY, DRAFT_VOICE_QUALITY_RUBRIC_HASH, PM_CLASSIFIER_QUALITY_RUBRIC_HASH,
  claimHarnessDisabled, extractClassifierOutputText, parseSpamCategory, spamJudgeSample,
} from './registry';
import { DRAFT_VOICE_QUALITY_RUBRIC, SCHEDULING_FACETS } from './rubrics';
import { op } from '../profile/settings';

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SINGULAR_OPERATOR_PATTERN_RE = new RegExp(
  `\\b${literal(op.name)}\\s+(?:will\\b|is going to\\b|personally\\b|handled this (?:directly|personally|${op.himself})|explicitly (?:confirms|confirmed|stated|said) ${op.he}\\b|is (?:doing|handling|completing|updating|deploying|writing|building) this|confirmed ${op.he} (?:will|${op.verb('is', 'are')}|handled))`,
  'i',
);

export interface PlanInput {
  intent: string;
  surfaceId: string;
  content: any[];
  messages?: unknown[];
  substrate: Record<string, unknown>;
  correlationId: string;
}

export interface JudgePlan {
  output: string;
  judges: PlannedJudge[];
  subjectColumns: Record<string, string>;
}

function planClassify(p: PlanInput): JudgePlan {
  const output = extractClassifierOutputText(p.content);
  return {
    output,
    judges: [{ kind: 'classifier', judgeSurfaceId: qualityJudgeSurface(p.surfaceId), dimensionIds: ['classification_quality_judged'] }],
    subjectColumns: {
      'prompt_versions.classifier_judge': PM_CLASSIFIER_QUALITY_RUBRIC_HASH,
      ...(SINGULAR_OPERATOR_PATTERN_RE.test(output) ? { singular_operator_pattern_present: 'true' } : {}),
    },
  };
}

/** The message the reply answers: the last one a person sent. Tool results and the server's own nudges come after it, and the
 *  chat stamps the time on a person's message only. Pure. */
export function latestQuestion(messages: unknown[] | undefined): string | undefined {
  const said = (messages ?? []).filter((m: any) => m?.role === 'user' && typeof m.content === 'string').map((m: any) => m.content as string);
  return said.filter((s) => s.includes('\n[Current date/time: ')).at(-1) ?? said.at(-1);
}

function planChat(p: PlanInput): JudgePlan {
  const cfg = CHAT_JUDGE_REGISTRY[p.intent];
  const hasToolUse = p.content.some((b) => b?.type === 'tool_use');
  const subjectColumns = {
    tool_invocations: extractExchangeToolInvocations(p.messages ?? null, p.content),
    is_terminal_turn: hasToolUse ? 'false' : 'true',
  };
  const output = extractChatResponseText(p.content);
  if (!output || hasToolUse) return { output: '', judges: [], subjectColumns };
  const question = latestQuestion(p.messages);
  return {
    output, subjectColumns,
    judges: [{
      kind: 'chat', judgeSurfaceId: qualityJudgeSurface(p.surfaceId), dimensionIds: [cfg.dimensionId], rubric: cfg.rubric,
      ...(cfg.claim && !claimHarnessDisabled() ? { claim: cfg.claim } : {}),
      ...(question ? { question } : {}),
    }],
  };
}

function planDraft(p: PlanInput): JudgePlan {
  const subjectColumns = { 'prompt_versions.draft_quality_judged': DRAFT_VOICE_QUALITY_RUBRIC_HASH };
  const output = extractChatResponseText(p.content);
  if (!output) return { output: '', judges: [], subjectColumns };
  return {
    output, subjectColumns,
    judges: [{
      kind: 'draft', judgeSurfaceId: qualityJudgeSurface(p.surfaceId), dimensionIds: ['draft_quality_judged'], rubric: DRAFT_VOICE_QUALITY_RUBRIC,
      ticketStatus: String(p.substrate['draft.ticket_status_at_call_time'] ?? 'unknown'),
    }],
  };
}

function planSpam(p: PlanInput): JudgePlan {
  if (p.substrate['spam.kind'] !== 'inbound-triage') return { output: '', judges: [], subjectColumns: {} };
  const output = extractClassifierOutputText(p.content);
  if (!output || !(parseSpamCategory(output) === 'unsure' || spamJudgeSample(p.correlationId))) {
    return { output: '', judges: [], subjectColumns: {} };
  }
  return {
    output, subjectColumns: {},
    judges: [{ kind: 'spam', judgeSurfaceId: qualityJudgeSurface(p.surfaceId), dimensionIds: ['spam_quality_judged'] }],
  };
}

function planScheduling(p: PlanInput): JudgePlan {
  const decision = p.content.find((b) => b?.type === 'tool_use' && b.name === 'report_scheduling_decision')?.input as Record<string, unknown> | undefined;
  const subjectColumns: Record<string, string> = decision && typeof decision === 'object' ? {
    'sched.intent':            decision.intent == null ? 'null' : String(decision.intent),
    'sched.proposed_times':    JSON.stringify(Array.isArray(decision.proposed_times) ? decision.proposed_times : []),
    'sched.surface_now':       String(decision.surface_now !== false),
    'sched.target_meeting_id': decision.target_meeting_id == null ? 'null' : String(decision.target_meeting_id),
    'sched.conflict_move':     decision.conflict_move == null ? 'null' : String(decision.conflict_move),
  } : {};
  const output = extractJudgeableOutput(p.content, 'tool', 'report_scheduling_decision');
  if (!output) return { output: '', judges: [], subjectColumns };
  return {
    output, subjectColumns,
    judges: [{ kind: 'facets', judgeSurfaceId: facetJudgeSurface(p.surfaceId), dimensionIds: SCHEDULING_FACETS.map((f) => f.id), facets: SCHEDULING_FACETS }],
  };
}

function planFor(p: PlanInput): JudgePlan {
  if (p.intent === 'classify') return planClassify(p);
  if (CHAT_JUDGE_REGISTRY[p.intent]) return planChat(p);
  if (p.intent === 'draft-voice') return planDraft(p);
  if (p.intent === 'spam-filter') return planSpam(p);
  if (p.intent === 'scheduling') return planScheduling(p);
  return { output: '', judges: [], subjectColumns: {} };
}

export async function planJudges(p: PlanInput): Promise<JudgePlan> {
  const plan = planFor(p);
  const off = String(process.env['SWARM_JUDGE_DISABLED'] ?? '').toLowerCase() === 'true';
  return off ? { ...plan, judges: [] } : plan;
}
