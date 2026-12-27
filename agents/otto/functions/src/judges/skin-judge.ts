// ─── The skin compose judge ─────────────────────────────────────────────────────────────────────
// Scores a compose_skin call against the image itself, on its own surface, otto.skin-compose.quality-v1.
// The prompt, tool and rubric handling are the ones Life's judges use. The rubric (rubrics/) is frozen:
// test/judge.test.ts pins its sha256.

import { createHash } from 'node:crypto';
import { strictTool } from '../swarm/strict-tools';

export const JUDGE_MODEL_ANTHROPIC = 'claude-haiku-5-5';
export const JUDGE_MAX_TOKENS = 768;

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

export const LIFE_QUALITY_JUDGE_TOOL = strictTool({
  name: 'report_quality',
  description: 'Report the continuous (0-10) quality score for this surface output.',
  input_schema: {
    type: 'object' as const,
    properties: {
      score:     { type: 'number', description: 'Continuous 0-10 quality score per the rubric anchors.' },
      rationale: { type: 'string', description: 'One-sentence rationale (persisted on the DimensionResult).' },
    },
    required: ['score', 'rationale'],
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

export async function runLifeQualityJudge(
  rubric: string,
  surfaceSystem: string,
  surfaceInput: string,
  judgeableOutput: string,
  client: { messages: { create: (p: any) => Promise<any> } },
  groundingFacts?: string,   // W0 spine: out-of-frame grounding.* / cohort.* facts
  images: any[] = [],        // image content blocks the judge must SEE (vision surfaces only)
): Promise<JudgeResult> {
  const start = Date.now();
  const judgeUser =
    (groundingFacts ? `${groundingFacts}\n\n` : '') +
    `─── SURFACE INPUT (system prompt + data it processed) ───\n\n` +
    `[SYSTEM]\n${surfaceSystem.slice(0, 8000)}\n\n` +
    `[INPUT]\n${surfaceInput.slice(0, 24000)}\n\n` +
    `─── SURFACE OUTPUT ───\n\n${judgeableOutput.slice(0, 6000)}\n\n` +
    `Rate this output per the rubric. Return a single tool call.`;
  try {
    const judgeResp = await client.messages.create({
      model:       JUDGE_MODEL_ANTHROPIC,
      max_tokens:  JUDGE_MAX_TOKENS,
      system:      rubric,
      // Without images the content stays the plain string — byte-for-byte what every text judge sent.
      messages:    [{ role: 'user', content: images.length ? [...images, { type: 'text', text: judgeUser }] : judgeUser }],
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
      servedModel:  judgeResp.model,   // Ask 2 (Holon #243) — judge served snapshot
      rubricHash:   fullRubricHash(rubric),
      contextScope: 'full_generating_prompt',  // fed [SYSTEM] + [INPUT] + surface OUTPUT
    };
  } catch (e: any) {
    return { ok: false, latencyMs: Date.now() - start, error: (e?.message ?? String(e)).slice(0, 200) };
  }
}
