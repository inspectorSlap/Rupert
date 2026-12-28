import { createHash } from 'crypto';
import { loadLensTypes } from '../platform/lens-types';
import { strictTool } from '../platform/strict-tools';

export const JUDGE_MODEL_ANTHROPIC = 'claude-haiku-5-5';

export const JUDGE_MAX_TOKENS      = 768;
/** The chat judge's: room to think, which counts toward it. */
export const CHAT_JUDGE_MAX_TOKENS  = 8192;

export interface JudgeResult {
  ok:           boolean;
  score?:       number;
  rationale?:   string;
  latencyMs:    number;
  inputTokens?: number;
  outputTokens?: number;
  servedModel?: string;
  rubricHash?:   string;
  contextScope?: JudgeContextScope;
  groundingCaps?: string;
  rubricSource?: 'facet' | 'default';
  rubricFacet?:  string;
  claim?:       JudgeClaimReport;
  error?:       string;
}

export type JudgeAssertionKind = 'tool-not-invoked' | 'datum-absent';
type JudgeAssertion =
  | { kind: 'tool-not-invoked'; tool: string }
  | { kind: 'datum-absent'; datum: string; reference?: string };
export type JudgeClaimReport =
  | { status: 'emitted'; assertions: JudgeAssertion[] }
  | { status: 'malformed'; reflectionAttempted: boolean; raw?: string };

export type JudgeContextScope =
  | 'rubric_actual'
  | 'rubric_actual_expected'
  | 'rubric_actual_expected_toolaware'
  | 'full_generating_prompt';

function canonicalizeRubric(rubric: string): string {
  return rubric
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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

export interface ClaimSpec {
  kinds: JudgeAssertionKind[];
  instructions: string;
  syntheticOnly?: boolean;
}

export function extractSnapshotGroundingDigest(input: string): string {
  try {
    const labels = [...input.matchAll(/\\?"label\\?"\s*:\s*\\?"((?:[^"\\]|\\.){0,80}?)\\?"/g)]
      .map(m => m[1].replace(/\\+/g, '').trim()).filter(Boolean);
    const ranges = ['uvi', 'uvIndex', 'humidity', 'temp', 'feelsLike', 'precipProbability', 'windSpeed', 'pressure']
      .map(k => {
        const vals = [...input.matchAll(new RegExp(`\\\\?"${k}\\\\?"\\s*:\\s*(-?[0-9]+(?:\\.[0-9]+)?)`, 'g'))]
          .map(m => parseFloat(m[1])).filter(n => !isNaN(n));
        if (!vals.length) return null;
        return `${k} ${Math.min(...vals)}–${Math.max(...vals)}`;
      }).filter(Boolean);
    const parts: string[] = [];
    if (labels.length) parts.push(`data-point labels: ${[...new Set(labels)].slice(0, 40).join(' · ')}`);
    if (ranges.length) parts.push(`weather value ranges (current + forecast hours): ${ranges.join(', ')}`);
    return parts.join('\n');
  } catch { return ''; }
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

export function buildClaimJudgeTool(baseTool: { name: string; description: string }, kinds: JudgeAssertionKind[]): typeof LIFE_QUALITY_JUDGE_TOOL {
  return strictTool({
    name: baseTool.name,
    description: baseTool.description,
    input_schema: {
      type: 'object' as const,
      properties: {
        rationale: { type: 'string', description: 'One sentence: what decided the score (persisted on the DimensionResult).' },
        assertions: {
          type: 'array',
          description: 'Mechanically-checkable claims about the output being ungrounded/unsupported. [] if the output fabricates nothing. See the CLAIM HARNESS section of the instructions.',
          items: {
            type: 'object',
            properties: {
              kind:      { type: 'string', enum: kinds },
              datum:     { type: 'string', description: 'datum-absent ONLY: the exact fabricated span (the ACCUSATION — the only field checked).' },
              reference: { type: 'string', description: 'datum-absent OPTIONAL: the real input value it should have matched (the yardstick — never checked, never the accusation).' },
              tool:      { type: 'string', description: 'tool-not-invoked ONLY: the exact tool name the output claimed was used.' },
            },
            required: ['kind'],
          },
        },
        score:     { type: 'number', description: 'Continuous 0-10 quality score per the rubric anchors.' },
      },
      required: ['rationale', 'assertions', 'score'],
    },
  }) as any;
}

export async function buildJudgeClaim(rawAssertions: unknown): Promise<JudgeClaimReport> {
  if (rawAssertions === undefined) {
    return { status: 'malformed', reflectionAttempted: false, raw: 'assertions field absent from forced tool call' };
  }
  let raw = '';
  try { raw = JSON.stringify(rawAssertions); } catch { raw = String(rawAssertions); }
  const types = await loadLensTypes();
  const parsed = types.JudgeClaimReportSchema.safeParse({ status: 'emitted', assertions: rawAssertions });
  return parsed.success
    ? (parsed.data as JudgeClaimReport)
    : { status: 'malformed', reflectionAttempted: false, raw: raw.slice(0, 500) };
}
