import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import * as mammoth from 'mammoth';
import * as logger from 'firebase-functions/logger';
import { z } from 'zod';
import { parseJsonFromClaude } from '../utils/parse-json';
import { getConfig } from '../firestore/config';
import { saveTrace } from '../firestore/traces';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { strictTool } from '../platform/strict-tools';

export interface ListContext {
  listKey:     string;
  listName:    string;
  description: string;
}

export const TranscriptItemSchema = z.object({
  title:       z.string().min(1),
  description: z.string(),
  reasoning:   z.string(),
  confidence:  z.number().min(0).max(1),
  speaker:     z.string().default('Unknown'),
  category:    z.enum(['feature', 'enhancement', 'bug', 'action', 'question']),
  list:        z.string().nullable().optional(),
  priority:    z.number().int().min(1).max(4).optional(),
});

const ClaudeItemsSchema = z.object({
  items: z.array(TranscriptItemSchema),
});

export type TranscriptItemRaw = z.infer<typeof TranscriptItemSchema>;

export interface TranscriptItem extends TranscriptItemRaw {
  id: string;
}

export interface TranscriptHints {
  source:          'upload' | 'wispr';
  meetingTitle?:   string;
  attendees?:      string[];
  likelyListKeys?: string[];
}

export interface TranscriptAnalysis {
  recommended:      TranscriptItem[];
  nearMiss:         TranscriptItem[];
  totalExtracted:   number;
  transcriptLength: number;
}

export const ANALYSIS_TOOL: Anthropic.Messages.Tool = strictTool({
  name: 'extract_transcript_items',
  description: 'Submit all action items, feature requests, bugs, and questions extracted from the transcript.',
  input_schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: 'Every discrete actionable item found in the transcript.',
        items: {
          type: 'object',
          properties: {
            title:       { type: 'string',  description: 'Concise imperative title, max 80 chars' },
            description: { type: 'string',  description: '2–4 sentences of context on what and why' },
            reasoning:   { type: 'string',  description: 'Why this was flagged as actionable' },
            confidence:  { type: 'number',  description: 'Confidence 0–1 this is a real actionable item' },
            speaker:     { type: 'string',  description: 'Name of the person who raised this, or "Multiple"' },
            category:    { type: 'string',  enum: ['feature', 'enhancement', 'bug', 'action', 'question'],
                           description: 'feature=new capability, enhancement=existing improvement, bug=broken, action=follow-up task, question=open question needing answer' },
            list:        { type: ['string', 'null'] },
            priority:    { type: 'integer', enum: [1, 2, 3, 4],
                           description: '1=urgent, 2=high, 3=normal, 4=low' },
          },
          required: ['title', 'description', 'reasoning', 'confidence', 'speaker', 'category'],
        },
      },
    },
    required: ['items'],
  },
});

const CHUNK_THRESHOLD  = 50_000;
const CHUNK_SIZE       = 45_000;
const CHUNK_MAX_TOKENS = 8192;

function chunkText(text: string): string[] {
  if (text.length <= CHUNK_SIZE) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_SIZE, text.length);
    if (end < text.length) {
      const lastNewline = text.lastIndexOf('\n', end);
      if (lastNewline > start + CHUNK_SIZE * 0.6) end = lastNewline + 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

function deduplicateItems(items: TranscriptItemRaw[]): TranscriptItemRaw[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = item.title.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().slice(0, 60);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function extractText(fileBuffer: Buffer, fileName: string): Promise<string> {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (ext === 'docx') {
    const result = await mammoth.extractRawText({ buffer: fileBuffer });
    if (result.messages.some(m => m.type === 'error')) {
      logger.warn('mammoth extraction warnings', { messages: result.messages });
    }
    return result.value;
  }
  return fileBuffer.toString('utf8');
}

const DEFAULT_RECOMMENDED_THRESHOLD = 0.55;
const NEAR_MISS_THRESHOLD           = 0.35;

function _transcriptVersionSubstrate(
  system:     string,
  user:       string,
  thresholds: Record<string, number>,
): Record<string, string> {
  const canonicalThresholds = Object.keys(thresholds).sort()
    .map(k => `${k}=${thresholds[k]}`).join('\n');
  return {
    'prompt_versions.transcript_extractor': createHash('sha1').update(system + user).digest('hex'),
    'firestore_versions.transcript_confidence_thresholds':
      createHash('sha1').update(`default=${DEFAULT_RECOMMENDED_THRESHOLD}\nnearMiss=${NEAR_MISS_THRESHOLD}\n${canonicalThresholds}`).digest('hex'),
  };
}

const TRANSCRIPT_LLM_TIMEOUT_MS = 270_000;

async function _extractItems(
  text:          string,
  systemPrompt:  string,
  model:         string,
  thresholds:    Record<string, number>,
  maxTokens      = 16000,
  source:        TranscriptHints['source'] = 'upload',
): Promise<{ items: TranscriptItemRaw[]; inputTokens: number; outputTokens: number; latencyMs: number }> {
  const startedAt = Date.now();
  const user      = `Transcript:\n\n${text}`;

  const response = await swarmLLM({
    intent:     'transcript-extract',
    surfaceId:  'pm.transcript-extractor-v1',
    system:     systemPrompt,
    user,
    model:      anthropicModelToCanonical(model),
    pinModel:   true,
    maxTokens,
    timeoutMs:  TRANSCRIPT_LLM_TIMEOUT_MS,
    tools:      [ANALYSIS_TOOL] as unknown as Anthropic.Tool[],
    toolChoice: { type: 'tool', name: 'extract_transcript_items' } as Anthropic.ToolChoice,
    substrate: {
      'classification_model_anthropic': model,
      'transcript.length_chars':        text.length,
      'transcript.source':              source,
      ..._transcriptVersionSubstrate(systemPrompt, user, thresholds),
    },
  });

  if (response.stop_reason === 'max_tokens') {
    throw new Error('Transcript too large: Claude hit the output token limit mid-extraction. Try a shorter transcript or split it into sections.');
  }

  const toolBlock = response.content.find(b => b.type === 'tool_use');
  if (!toolBlock || toolBlock.type !== 'tool_use') {
    throw new Error('Claude did not call extract_transcript_items tool as required');
  }

  const parsed = ClaudeItemsSchema.safeParse(toolBlock.input);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    logger.error('Zod validation failed on transcript extraction', { flat });
    throw new Error(`Claude returned invalid transcript structure: ${JSON.stringify(flat.fieldErrors)}`);
  }

  return {
    items:        parsed.data.items,
    inputTokens:  response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    latencyMs:    response.swarm_mediation_latency_ms ?? (Date.now() - startedAt),
  };
}

async function _reflectItems(
  firstPassItems: TranscriptItemRaw[],
  validListKeys:  Set<string>,
): Promise<{ items: TranscriptItemRaw[]; tokens: number }> {
  const itemsJson = JSON.stringify(firstPassItems, null, 2);
  const listKeysStr = validListKeys.size > 0 ? `Valid list keys: ${[...validListKeys].join(', ')}` : '';

  const system =
    `You are reviewing a list of items extracted from a business call transcript. Your job is to improve quality by removing noise and fixing errors.

${listKeysStr}

Review each item and:
1. Remove true duplicates or near-duplicates (keep the better-written one)
2. Remove items that are not genuinely actionable (e.g. vague observations, context-setting)
3. Correct any items assigned to the wrong list key
4. Add any clearly important items that were missed
5. Do NOT change confidence scores unless they are obviously wrong

Return only JSON — no prose, no fences:
{"items": [...same schema as input...]}`;

  const user = `First-pass items:\n${itemsJson}`;

  const startedAt = Date.now();
  const model = 'claude-haiku-5-5';
  const response = await swarmLLM({
    intent:    'transcript-reflection',
    surfaceId: 'pm.transcript-reflection-v1',
    system,
    user,
    model:     anthropicModelToCanonical(model),
    maxTokens: 16000,
    timeoutMs: TRANSCRIPT_LLM_TIMEOUT_MS,
    substrate: {
      'classification_model_anthropic': model,
      'first_pass_item_count':          firstPassItems.length,
      'valid_list_count':               validListKeys.size,
      'prompt_versions.transcript_reflection':
        createHash('sha1').update(system + user).digest('hex'),
    },
  });

  const raw = response.content[0];
  if (!raw || raw.type !== 'text' || !('text' in raw)) {
    logger.warn('Reflection pass: unexpected response type — using first-pass results');
    return { items: firstPassItems, tokens: 0 };
  }

  try {
    const reflectionParsed = ClaudeItemsSchema.safeParse(parseJsonFromClaude(raw.text));
    if (!reflectionParsed.success) {
      logger.warn('Reflection pass: Zod validation failed — using first-pass results', {
        error: reflectionParsed.error.flatten(),
      });
      return { items: firstPassItems, tokens: response.usage.input_tokens };
    }
    logger.info('Reflection pass: applied', {
      before: firstPassItems.length,
      after:  reflectionParsed.data.items.length,
      latencyMs: response.swarm_mediation_latency_ms ?? (Date.now() - startedAt),
    });
    return {
      items:  reflectionParsed.data.items,
      tokens: response.usage.input_tokens + response.usage.output_tokens,
    };
  } catch (err: any) {
    logger.warn('Reflection pass: parse error — using first-pass results', { err: err?.message });
    return { items: firstPassItems, tokens: 0 };
  }
}

export function meetingSection(hints: TranscriptHints, lists: ListContext[]): string {
  if (hints.source !== 'wispr') return '';
  const likely = (hints.likelyListKeys ?? []).filter(k => lists.some(l => l.listKey === k));
  return [
    '',
    `Meeting: ${hints.meetingTitle ?? 'unknown'}`,
    `Attendees: ${hints.attendees?.length ? hints.attendees.join(', ') : 'unknown'}`,
    likely.length ? `Lists of the attendees' companies (a hint, not a rule): ${likely.join(', ')}` : '',
    'The transcript is Wispr Flow\'s, labelled by speaker; speaker labels can be generic ("Speaker 1").',
    lists.length > 1 ? 'Work on a project that has none of the lists above still counts as an item; set its list to null.' : '',
    '',
  ].filter((line, i, all) => line !== '' || i === 0 || i === all.length - 1).join('\n');
}

export async function analyzeTranscript(
  text: string,
  selectedLists?: ListContext[],
  hints: TranscriptHints = { source: 'upload' },
): Promise<TranscriptAnalysis> {
  const cfg = await getConfig();

  const isSingle = selectedLists?.length === 1;
  const isMulti  = (selectedLists?.length ?? 0) > 1;
  const mode     = isSingle ? 'single' : isMulti ? 'multi' : 'generic';

  const listKey0   = isSingle ? selectedLists![0].listKey : null;
  const overrides  = cfg.transcriptConfidenceThresholds ?? {};
  const recommendedThreshold = listKey0 && overrides[listKey0] != null
    ? overrides[listKey0]
    : DEFAULT_RECOMMENDED_THRESHOLD;

  let contextSection   = '';
  let attributeSection = '';
  let listField        = '';

  if (isSingle) {
    const l = selectedLists![0];
    contextSection = `\nContext — all items in this transcript relate to "${l.listName}":\n${l.description}\n`;
  }

  if (isMulti) {
    const listLines = selectedLists!
      .map(l => `- ${l.listKey}: "${l.listName}" — ${l.description}`)
      .join('\n');
    contextSection = `\nPre-selected ClickUp lists for this transcript:\n${listLines}\n`;
    attributeSection = `
For each item, set "list" to the listKey it belongs to based on:
  1. Which client/project is being discussed at that point in the conversation.
  2. What type of item it is — the list description tells you what belongs there.
Set "list" to null only if you genuinely cannot determine the right list.`;
    listField = `\n  list: one of ${selectedLists!.map(l => `"${l.listKey}"`).join(', ')} or null`;
  }

  contextSection += meetingSection(hints, selectedLists ?? []);

  const systemPrompt = `You are analyzing a business call transcript to extract actionable items, feature requests, and enhancement ideas.${contextSection}
Your job is to identify EVERY discrete feature, enhancement, idea, or action item that was discussed — even vague or nascent ones. Be LENIENT.

Flag an item if ANY of the following apply:
- Someone said it "could", "should", "would be good to", "needs to", or "let's" build/add/change something
- It was identified as an action item, follow-up, or thing requiring further discussion
- A problem was described that implies a product solution
- A suggestion was made, even informally
- An open question was raised that needs someone to find an answer

Categories (pick the CLOSEST fit — do not use "other"):
- feature:      a new capability to build or add
- enhancement:  improvement to something that already exists
- bug:          something broken or not working correctly
- action:       a follow-up task or decision that doesn't require building something
- question:     an open question raised that needs research or a decision

Confidence guide:
- 0.8–1.0: clearly stated as something to build, with agreement from multiple people
- 0.6–0.79: clearly discussed but may need scoping or had some ambiguity
- 0.4–0.59: mentioned once or briefly, implied rather than explicit
- 0.2–0.39: very vague, passing mention, or requires significant inference
${attributeSection}${listField}

Call the extract_transcript_items tool with all items you find.`;

  const isLarge = text.length > CHUNK_THRESHOLD;

  logger.info('analyzeTranscript: sending to Claude', {
    chars: text.length,
    mode,
    chunked: isLarge,
    model: cfg.classificationModel,
    lists: selectedLists?.map(l => l.listKey) ?? [],
    reflection: cfg.transcriptReflectionEnabled && !isLarge,
  });

  const startedAt = Date.now();
  let firstPassTokens = { input: 0, output: 0 };

  let allItemsRaw: TranscriptItemRaw[];

  if (isLarge) {
    const chunks = chunkText(text);
    logger.info('analyzeTranscript: chunking', { chunks: chunks.length, model: cfg.classificationModel });

    const chunkResults = await Promise.all(
      chunks.map(chunk => _extractItems(chunk, systemPrompt, cfg.classificationModel, overrides, CHUNK_MAX_TOKENS, hints.source))
    );

    firstPassTokens = chunkResults.reduce(
      (acc, r) => ({ input: acc.input + r.inputTokens, output: acc.output + r.outputTokens }),
      { input: 0, output: 0 }
    );

    const merged = chunkResults.flatMap(r => r.items);
    allItemsRaw = deduplicateItems(merged);

    logger.info('analyzeTranscript: chunks merged', {
      chunks: chunks.length,
      beforeDedup: merged.length,
      afterDedup: allItemsRaw.length,
    });

  } else {
    const firstPass = await _extractItems(text, systemPrompt, cfg.classificationModel, overrides, undefined, hints.source);
    allItemsRaw = firstPass.items;
    firstPassTokens = { input: firstPass.inputTokens, output: firstPass.outputTokens };
  }

  let reflectionTokens = 0;

  const validKeys = new Set(selectedLists?.map(l => l.listKey) ?? []);
  if (cfg.transcriptReflectionEnabled && allItemsRaw.length > 0) {
    const reflection = await _reflectItems(allItemsRaw, validKeys);
    reflectionTokens = reflection.tokens;
    allItemsRaw      = reflection.items;
  }

  const withIds: TranscriptItem[] = allItemsRaw.map((item, i) => {
    const cleanedList = isMulti && item.list
      ? (validKeys.has(item.list) ? item.list : null)
      : undefined;
    return { ...item, id: `item_${i}_${Date.now()}`, list: cleanedList };
  });

  const recommended = withIds
    .filter(i => i.confidence >= recommendedThreshold)
    .sort((a, b) => b.confidence - a.confidence);

  const nearMiss = withIds
    .filter(i => i.confidence >= NEAR_MISS_THRESHOLD && i.confidence < recommendedThreshold)
    .sort((a, b) => b.confidence - a.confidence);

  logger.info('analyzeTranscript: complete', {
    total: allItemsRaw.length, recommended: recommended.length, nearMiss: nearMiss.length,
    latencyMs: Date.now() - startedAt,
  });

  const modelUsed = cfg.classificationModel;
  saveTrace({
    type:               'transcript',
    model:              modelUsed,
    modelUsed,
    promptPreview:      systemPrompt.slice(0, 400),
    prompt:             systemPrompt,
    rawResponse:        JSON.stringify({ items: allItemsRaw }),
    result:             { recommended: recommended.length, nearMiss: nearMiss.length },
    inputTokens:        firstPassTokens.input,
    outputTokens:       firstPassTokens.output,
    latencyMs:          Date.now() - startedAt,
    transcriptMode:     mode,
    transcriptLength:   text.length,
    totalExtracted:     allItemsRaw.length,
    reflectionEnabled:  cfg.transcriptReflectionEnabled && !isLarge,
    reflectionItemCount: (cfg.transcriptReflectionEnabled && !isLarge) ? allItemsRaw.length : undefined,
    reflectionTokens:   reflectionTokens > 0 ? reflectionTokens : undefined,
  }).catch((err: any) => logger.warn('analyzeTranscript: trace save failed', { err: err?.message }));

  return { recommended, nearMiss, totalExtracted: allItemsRaw.length, transcriptLength: text.length };
}
