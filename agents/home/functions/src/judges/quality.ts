// ─── The holistic quality judge ─────────────────────────────────────────────────────────────────
// Scores one surface output 0 to 10 against its rubric. Prompt, tool and rubric hashing are the swarm's
// (RupertLife functions/src/judges/life-quality.ts, by way of Otto's skin-judge.ts), so a score here means what it means
// in the other agents. Rubric text never lives here: judges/rubrics/, one file per judge.

import { createHash } from 'node:crypto';
import { strictTool } from '../platform/strict-tools';

export const JUDGE_MODEL_ANTHROPIC = 'claude-haiku-5-5';
/** Room for the reasoning, which comes before the score. */
export const JUDGE_MAX_TOKENS = 8192;

export interface JudgeResult {
  ok: boolean;
  score?: number;
  rationale?: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  servedModel?: string;
  rubricHash?: string;
  contextScope?: 'full_generating_prompt';
  error?: string;
}

function canonicalizeRubric(rubric: string): string {
  return rubric
    .replace(/\r\n?/g, '\n')      // CRLF / CR → LF (incidental line-ending)
    .replace(/[^\S\n]+/g, ' ')    // collapse horizontal whitespace runs → single space
    .replace(/ *\n/g, '\n')       // strip trailing horizontal whitespace before newlines
    .replace(/\n{3,}/g, '\n\n')   // collapse 3+ blank lines → one (incidental structure)
    .trim();                       // strip leading/trailing whitespace
}

export function fullRubricHash(rubric: string): string {
  return createHash('sha256').update(canonicalizeRubric(rubric), 'utf8').digest('hex');
}

export function extractChatResponseText(content: any[]): string {
  return content
    .filter((b: any) => b && b.type === 'text')
    .map((b: any) => b.text)
    .join('\n')
    .trim();
}

// A model writes the fields in this order. The score is last, so it is given on the reasoning and not explained afterwards.
export const QUALITY_JUDGE_TOOL = strictTool({
  name: 'report_quality',
  description: 'Work the judgment out, then report the continuous (0-10) quality score for this surface output.',
  input_schema: {
    type: 'object' as const,
    properties: {
      reasoning: { type: 'string', description: 'Written first. Take the output claim by claim: what the input says about it, and whether the claim holds. Then weigh what you found against the rubric.' },
      rationale: { type: 'string', description: 'One sentence from that reasoning: what decided the score (persisted on the DimensionResult).' },
      score:     { type: 'number', description: 'Continuous 0-10 quality score per the rubric anchors, as the reasoning supports it.' },
    },
    required: ['reasoning', 'rationale', 'score'],
  },
});

export function extractJudgeableOutput(rawContent: any[], mode: 'text' | 'tool', outputTool?: string): string {
  if (mode === 'text') {
    const hasToolUse = rawContent.some((b: any) => b && b.type === 'tool_use');
    return hasToolUse ? '' : extractChatResponseText(rawContent);
  }
  const block = rawContent.find((b: any) => b && b.type === 'tool_use' && b.name === outputTool);
  if (!block || block.input == null) return '';
  try { return JSON.stringify(block.input); } catch { return ''; }
}

export function formatGroundingFacts(substrate: Record<string, unknown> | undefined): string {
  if (!substrate) return '';
  const facts = Object.entries(substrate)
    .filter(([k]) => /^(grounding|cohort)\./.test(k))
    .map(([k, v]) => `  ${k.replace(/^(grounding|cohort)\./, '')}: ${String(v)}`);
  if (!facts.length) return '';
  return (
    `[GROUNDING FACTS — the raw inputs the producer actually read (name: value, source). ` +
    `These are ground truth the producer may NOT have surfaced in its output; score the ` +
    `output against THESE, and flag any output that contradicts or misreads them.]\n` +
    facts.join('\n')
  );
}

// Far above what any surface here sends. RupertLife cuts the input at 24,000 characters; Rupert's first real shopping plan
// read more than that and was marked down for citing products the judge had not been shown (2026-12-13).
const MAX_SYSTEM = 30_000;
const MAX_INPUT = 200_000;
const MAX_OUTPUT = 30_000;
/** What is cut is said to be, so nothing past the cut is taken for invented. */
const shown = (text: string, most: number): string =>
  (text.length <= most ? text : `${text.slice(0, most)}\n[CUT HERE: ${text.length - most} more characters were given to the producer. Don't judge what depends on them.]`);

export async function runQualityJudge(
  rubric: string,
  surfaceSystem: string,
  surfaceInput: string,
  judgeableOutput: string,
  client: { messages: { create: (p: any) => Promise<any> } },
  groundingFacts?: string,   // W0 spine: out-of-frame grounding.* / cohort.* facts
): Promise<JudgeResult> {
  const start = Date.now();
  const judgeUser =
    (groundingFacts ? `${groundingFacts}\n\n` : '') +
    `─── SURFACE INPUT (system prompt + data it processed) ───\n\n` +
    `[SYSTEM]\n${shown(surfaceSystem, MAX_SYSTEM)}\n\n` +
    `[INPUT]\n${shown(surfaceInput, MAX_INPUT)}\n\n` +
    `─── SURFACE OUTPUT ───\n\n${shown(judgeableOutput, MAX_OUTPUT)}\n\n` +
    `Rate this output per the rubric. Return a single tool call.`;
  try {
    const judgeResp = await client.messages.create({
      model:       JUDGE_MODEL_ANTHROPIC,
      max_tokens:  JUDGE_MAX_TOKENS,
      system:      rubric,
      messages:    [{ role: 'user', content: judgeUser }],
      tools:       [QUALITY_JUDGE_TOOL as any],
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
      servedModel:  judgeResp.model,   // Ask 2 (Holon #243) — judge served snapshot
      rubricHash:   fullRubricHash(rubric),
      contextScope: 'full_generating_prompt',  // fed [SYSTEM] + [INPUT] + surface OUTPUT
    };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}
