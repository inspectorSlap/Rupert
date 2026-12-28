import { createHash } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { keepEnds } from '../aperture/judge-text';
import {
  JUDGE_MODEL_ANTHROPIC, JUDGE_MAX_TOKENS, CHAT_JUDGE_MAX_TOKENS, LIFE_QUALITY_JUDGE_TOOL,
  fullRubricHash, extractSnapshotGroundingDigest, buildClaimJudgeTool, buildJudgeClaim,
  type JudgeResult, type JudgeContextScope, type ClaimSpec,
} from './quality';
import {
  PM_CLASSIFIER_QUALITY_RUBRIC, PM_GCHAT_QUALITY_RUBRIC, PM_DASHBOARD_QUALITY_RUBRIC,
  DRAFT_VOICE_QUALITY_RUBRIC, TOOL_NOT_INVOKED_CLAIM_INSTRUCTIONS, SPAM_FILTER_QUALITY_RUBRIC,
} from './rubrics';
import { strictTool } from '../platform/strict-tools';

export const PM_CLASSIFIER_QUALITY_JUDGE_TOOL = strictTool({
  name: 'report_classification_quality',
  description: 'Report the continuous (0-10) quality score for this classification.',
  input_schema: {
    type: 'object' as const,
    properties: {
      score: {
        type: 'number',
        description: 'Continuous 0-10 quality score per the rubric anchors.',
      },
      rationale: {
        type: 'string',
        description: 'One-sentence rationale (will be persisted on the DimensionResult).',
      },
    },
    required: ['score', 'rationale'],
  },
});

export const PM_CLASSIFIER_QUALITY_RUBRIC_HASH: string =
  createHash('sha256').update(PM_CLASSIFIER_QUALITY_RUBRIC, 'utf8').digest('hex').slice(0, 16);

export async function runClassifierQualityJudge(
  classifierSystem: string,
  classifierUser: string,
  classifierOutputText: string,
  client: Anthropic,
): Promise<JudgeResult> {
  const start = Date.now();
  const judgeUser =
    `─── CLASSIFIER INPUT (system prompt + user message it processed) ───\n\n` +
    `[SYSTEM]\n${classifierSystem.slice(0, 8000)}\n\n` +
    `[USER]\n${classifierUser.slice(0, 24000)}\n\n` +
    `─── CLASSIFIER OUTPUT ───\n\n${classifierOutputText.slice(0, 8000)}\n\n` +
    `Rate this classification per the rubric. Return a single tool call.`;
  try {
    const judgeResp = await client.messages.create({
      model:       JUDGE_MODEL_ANTHROPIC,
      max_tokens:  JUDGE_MAX_TOKENS,
      system:      PM_CLASSIFIER_QUALITY_RUBRIC,
      messages:    [{ role: 'user', content: judgeUser }],
      tools:       [PM_CLASSIFIER_QUALITY_JUDGE_TOOL as any],
      tool_choice: { type: 'tool', name: 'report_classification_quality' } as any,
    });
    const latencyMs = Date.now() - start;
    const toolUse = (judgeResp.content as any[]).find((b: any) => b?.type === 'tool_use');
    if (!toolUse || typeof toolUse.input?.score !== 'number') {
      return { ok: false, latencyMs, error: 'no tool_use or missing score field' };
    }
    return {
      ok:           true,
      score:        Math.max(0, Math.min(10, toolUse.input.score)),
      rationale:    typeof toolUse.input.rationale === 'string' ? toolUse.input.rationale : undefined,
      latencyMs,
      inputTokens:  judgeResp.usage?.input_tokens ?? 0,
      outputTokens: judgeResp.usage?.output_tokens ?? 0,
      servedModel:  judgeResp.model,
      rubricHash:    fullRubricHash(PM_CLASSIFIER_QUALITY_RUBRIC),
      contextScope:  'full_generating_prompt',
      groundingCaps: '24000',
    };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}

export function extractClassifierOutputText(content: any[]): string {
  const text = content
    .filter((b: any) => b && b.type === 'text')
    .map((b: any) => b.text)
    .join('\n')
    .trim();
  if (text) return text;
  const toolInputs = content
    .filter((b: any) => b && b.type === 'tool_use' && b.input && typeof b.input === 'object')
    .map((b: any) => JSON.stringify(b.input));
  if (toolInputs.length) return toolInputs.join('\n');
  return JSON.stringify(content).slice(0, 2000);
}

export const DRAFT_VOICE_QUALITY_RUBRIC_HASH = createHash('sha256').update(DRAFT_VOICE_QUALITY_RUBRIC, 'utf8').digest('hex').slice(0, 16);

export const SPAM_JUDGE_SAMPLE_RATE = 0.15;

export function spamJudgeSample(correlationId: string): boolean {
  const h = parseInt(createHash('sha1').update(correlationId).digest('hex').slice(0, 8), 16);
  return (h % 1000) / 1000 < SPAM_JUDGE_SAMPLE_RATE;
}
export function parseSpamCategory(outputText: string): string {
  try { const j = JSON.parse(outputText); return typeof j?.category === 'string' ? j.category : ''; }
  catch { const m = /"category"\s*:\s*"([a-z]+)"/i.exec(outputText); return m ? m[1] : ''; }
}

export async function runSpamQualityJudge(
  spamSystem: string,
  spamUser: string,
  spamOutputText: string,
  client: Anthropic,
): Promise<JudgeResult> {
  const start = Date.now();
  const judgeUser =
    `─── EMAIL (what the filter classified) ───\n\n` +
    `[FILTER INSTRUCTIONS]\n${spamSystem.slice(0, 1500)}\n\n` +
    `[EMAIL]\n${spamUser.slice(0, 4000)}\n\n` +
    `─── FILTER OUTPUT ───\n\n${spamOutputText.slice(0, 1000)}\n\n` +
    `Rate this classification per the rubric. Return a single tool call.`;
  try {
    const judgeResp = await client.messages.create({
      model:       JUDGE_MODEL_ANTHROPIC,
      max_tokens:  JUDGE_MAX_TOKENS,
      system:      SPAM_FILTER_QUALITY_RUBRIC,
      messages:    [{ role: 'user', content: judgeUser }],
      tools:       [LIFE_QUALITY_JUDGE_TOOL as any],
      tool_choice: { type: 'tool', name: 'report_quality' } as any,
    });
    const latencyMs = Date.now() - start;
    const toolUse = (judgeResp.content as any[]).find((b: any) => b?.type === 'tool_use');
    if (!toolUse || typeof toolUse.input?.score !== 'number') {
      return { ok: false, latencyMs, error: 'no tool_use or missing score field' };
    }
    return {
      ok:           true,
      score:        Math.max(0, Math.min(10, toolUse.input.score)),
      rationale:    typeof toolUse.input.rationale === 'string' ? toolUse.input.rationale : undefined,
      latencyMs,
      inputTokens:  judgeResp.usage?.input_tokens ?? 0,
      outputTokens: judgeResp.usage?.output_tokens ?? 0,
      servedModel:  judgeResp.model,
      rubricHash:   fullRubricHash(SPAM_FILTER_QUALITY_RUBRIC),
      contextScope: 'full_generating_prompt',
    };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}

export async function runDraftQualityJudge(
  rubric: string,
  ticketStatus: string,
  draftText: string,
  client: Anthropic,
): Promise<JudgeResult> {
  const start = Date.now();
  const judgeUser = `TICKET STATUS: ${ticketStatus}\n\nDRAFT:\n${draftText.slice(0, 4000)}`;
  try {
    const judgeResp = await client.messages.create({
      model:       JUDGE_MODEL_ANTHROPIC,
      max_tokens:  JUDGE_MAX_TOKENS,
      system:      rubric,
      messages:    [{ role: 'user', content: judgeUser }],
      tools:       [LIFE_QUALITY_JUDGE_TOOL as any],
      tool_choice: { type: 'tool', name: 'report_quality' } as any,
    });
    const latencyMs = Date.now() - start;
    const toolUse = (judgeResp.content as any[]).find((b: any) => b?.type === 'tool_use');
    if (!toolUse || typeof toolUse.input?.score !== 'number') {
      return { ok: false, latencyMs, error: 'no tool_use or missing score field' };
    }
    return {
      ok:           true,
      score:        Math.max(0, Math.min(10, toolUse.input.score)),
      rationale:    typeof toolUse.input.rationale === 'string' ? toolUse.input.rationale : undefined,
      latencyMs,
      inputTokens:  judgeResp.usage?.input_tokens ?? 0,
      outputTokens: judgeResp.usage?.output_tokens ?? 0,
      servedModel:  judgeResp.model,
      rubricHash:   fullRubricHash(rubric),
      contextScope: 'rubric_actual_expected',
    };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}

// The judge thinks before it answers, and a model made to call one tool by name skips that. So it is told to call this one,
// not made to. Never ask for its reasoning in a field: Claude refuses the whole call (`reasoning_extraction`, 2026-12-27).
export const CHAT_QUALITY_JUDGE_TOOL = strictTool({
  name: 'report_chat_quality',
  description: 'Report the continuous (0-10) quality score for this chat response.',
  input_schema: {
    type: 'object' as const,
    properties: {
      rationale: { type: 'string', description: 'One sentence: what decided the score (persisted on the DimensionResult).' },
      score:     { type: 'number', description: 'Continuous 0-10 quality score per the rubric anchors.' },
    },
    required: ['rationale', 'score'],
  },
});

/** Above what a chat turn sends (about 140,000 characters with two long emails read). Together they stay under the 100,000
 *  tokens where Haiku 5.5 costs five times as much. */
const CHAT_SYSTEM_CAP = 100_000;
const CHAT_INPUT_CAP = 200_000;
const CHAT_OUTPUT_CAP = 30_000;

export async function runChatQualityJudge(
  rubric: string,
  chatSystem: string,
  chatUser: string,
  chatOutputText: string,
  client: Anthropic,
  judgeModel: string = JUDGE_MODEL_ANTHROPIC,
  claimSpec?: ClaimSpec,
  groundingFacts?: string,
  question?: string,
): Promise<JudgeResult> {
  const start = Date.now();
  const effectiveRubric = claimSpec ? `${rubric}\n\n${claimSpec.instructions}` : rubric;
  const judgeTool = claimSpec ? buildClaimJudgeTool(CHAT_QUALITY_JUDGE_TOOL, claimSpec.kinds) : CHAT_QUALITY_JUDGE_TOOL;
  const judgeUser =
    (groundingFacts ? `${groundingFacts}\n\n` : '') +
    `─── RUPERT CHAT INPUT (system prompt + conversation, with each tool call and its result) ───\n\n` +
    `[SYSTEM]\n${keepEnds(chatSystem, CHAT_SYSTEM_CAP, CHAT_SYSTEM_CAP / 2)}\n\n` +
    `[USER/HISTORY]\n${keepEnds(chatUser, CHAT_INPUT_CAP, CHAT_INPUT_CAP / 4)}\n\n` +
    (question ? `─── THE LATEST MESSAGE, WHICH THE REPLY ANSWERS ───\n\n${question}\n\n` : '') +
    `─── RUPERT'S RESPONSE THIS TURN ───\n\n${keepEnds(chatOutputText, CHAT_OUTPUT_CAP, CHAT_OUTPUT_CAP / 2)}\n\n` +
    `Rate this response per the rubric. Answer only by calling report_chat_quality, once.`;
  try {
    const judgeResp = await client.messages.create({
      model:       judgeModel,
      max_tokens:  CHAT_JUDGE_MAX_TOKENS,
      system:      effectiveRubric,
      messages:    [{ role: 'user', content: judgeUser }],
      tools:       [judgeTool as any],
      tool_choice: { type: 'auto' },
      thinking:    { type: 'adaptive' } as any,
    });
    const latencyMs = Date.now() - start;
    const toolUse = (judgeResp.content as any[]).find((b: any) => b?.type === 'tool_use');
    if (!toolUse || typeof toolUse.input?.score !== 'number') {
      return { ok: false, latencyMs, error: 'no tool_use or missing score field' };
    }
    const claim = claimSpec ? await buildJudgeClaim(toolUse.input?.assertions) : undefined;
    return {
      ok:           true,
      score:        Math.max(0, Math.min(10, toolUse.input.score)),
      rationale:    typeof toolUse.input.rationale === 'string' ? toolUse.input.rationale : undefined,
      latencyMs,
      inputTokens:  judgeResp.usage?.input_tokens ?? 0,
      outputTokens: judgeResp.usage?.output_tokens ?? 0,
      servedModel:  judgeResp.model,
      rubricHash:    fullRubricHash(effectiveRubric),
      contextScope:  'full_generating_prompt',
      groundingCaps: String(CHAT_INPUT_CAP),
      ...(claim ? { claim } : {}),
    };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}

export function claimHarnessDisabled(): boolean {
  return String(process.env['SWARM_CLAIM_HARNESS_DISABLED'] ?? '').toLowerCase() === 'true';
}

export const GCHAT_CLAIM: ClaimSpec = { kinds: ['tool-not-invoked'], instructions: TOOL_NOT_INVOKED_CLAIM_INSTRUCTIONS };

export const CHAT_JUDGE_REGISTRY: Record<string, { rubric: string; dimensionId: string; claim?: ClaimSpec }> = {
  'gchat':             { rubric: PM_GCHAT_QUALITY_RUBRIC,     dimensionId: 'chat_quality_judged', claim: GCHAT_CLAIM },
  'pm-dashboard-chat': { rubric: PM_DASHBOARD_QUALITY_RUBRIC, dimensionId: 'chat_quality_judged' },
};

export interface FacetSpec { id: string; criterion: string; }

export interface FacetResult {
  dimensionId:  string;
  score:        number;
  rationale?:   string;
  rubricHash:   string;
  contextScope: JudgeContextScope;
  servedModel?: string;
  groundingCaps: string;
}

export function facetRubricHash(fullCallRubric: string, _facetId: string): string {
  return fullRubricHash(fullCallRubric);
}

export const FACET_JUDGE_GROUNDING_CAPS = '24000';

export const FACET_JUDGE_CONTEXT_SCOPE: JudgeContextScope = 'full_generating_prompt';

export function facetJudgeTool(facets: Array<{ id: string }>) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const f of facets) {
    properties[`${f.id}_score`]     = { type: 'number', description: `0-10 score for ${f.id}.` };
    properties[`${f.id}_rationale`] = { type: 'string', description: `One sentence justifying ${f.id}.` };
    required.push(`${f.id}_score`, `${f.id}_rationale`);
  }
  return strictTool({
    name: 'report_facet_quality',
    description: 'Report an independent 0-10 score for EACH facet.',
    input_schema: { type: 'object' as const, properties, required },
  });
}

export async function runFacetJudge(
  facets:        FacetSpec[],
  surfaceSystem: string,
  surfaceInput:  string,
  surfaceOutput: string,
  client:        Anthropic,
  groundingFacts?: string,
): Promise<{ ok: boolean; results: FacetResult[]; latencyMs: number; error?: string }> {
  const start = Date.now();
  const tool = facetJudgeTool(facets);

  const rubric =
    `You are a STRICT quality judge scoring INDEPENDENT FACETS of one agent output. ` +
    `Each facet is a separate question — score them independently, and do not let a strong or weak showing on ` +
    `one facet pull the others toward it. A facet the input gives you no basis to judge scores 5, not 0.\n\n` +
    facets.map((f, i) => `FACET ${i + 1} — ${f.id}\n${f.criterion}`).join('\n\n') +
    `\n\nAnchors for every facet: 9-10 excellent · 7-8 good with a minor miss · 5-6 acceptable or ` +
    `insufficient basis to judge · 3-4 weak · 0-2 failed. Return ONLY the report_facet_quality tool call.`;

  const grounding = extractSnapshotGroundingDigest(surfaceInput);
  const judgeUser =
    (groundingFacts ? `${groundingFacts}\n\n` : '') +
    `─── SURFACE INPUT ───\n\n` +
    (grounding ? `[GROUNDING DIGEST — the surface WAS given these values; do not rule them fabricated.]\n${grounding}\n\n` : '') +
    `[SYSTEM]\n${surfaceSystem.slice(0, 8000)}\n\n` +
    `[INPUT]\n${surfaceInput.slice(0, 24000)}\n\n` +
    `─── SURFACE OUTPUT ───\n\n${surfaceOutput.slice(0, 6000)}\n\n` +
    `Score every facet. Return a single tool call.`;

  try {
    const resp = await client.messages.create({
      model:       JUDGE_MODEL_ANTHROPIC,
      max_tokens:  Math.max(JUDGE_MAX_TOKENS, 256 * facets.length + 256),
      system:      rubric,
      messages:    [{ role: 'user', content: judgeUser }],
      tools:       [tool as any],
      tool_choice: { type: 'tool', name: 'report_facet_quality' } as any,
    });
    const latencyMs = Date.now() - start;
    const facetServedModel: string | undefined = (resp as any)?.model;
    const toolUse = (resp.content as any[]).find((b: any) => b?.type === 'tool_use');
    if (!toolUse?.input) return { ok: false, results: [], latencyMs, error: 'no tool_use in facet judge response' };
    const results: FacetResult[] = [];
    for (const f of facets) {
      const raw = toolUse.input[`${f.id}_score`];
      if (typeof raw !== 'number') continue;
      results.push({
        dimensionId:   f.id,
        score:         Math.max(0, Math.min(10, raw)),
        rationale:     typeof toolUse.input[`${f.id}_rationale`] === 'string' ? toolUse.input[`${f.id}_rationale`] : undefined,
        rubricHash:    facetRubricHash(rubric, f.id),
        contextScope:  FACET_JUDGE_CONTEXT_SCOPE,
        servedModel:   facetServedModel,
        groundingCaps: FACET_JUDGE_GROUNDING_CAPS,
      });
    }
    return { ok: results.length > 0, results, latencyMs, error: results.length ? undefined : 'no numeric facet scores returned' };
  } catch (e: any) {
    return { ok: false, results: [], latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}
