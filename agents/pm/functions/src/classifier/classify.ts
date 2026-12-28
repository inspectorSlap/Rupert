import { z } from 'zod';
import { ParsedEmail } from '../gmail/reader';
import { buildClassificationPrompt } from './prompt';
import { ListKey, RupertLabel, LIST_DISPLAY_NAMES } from '../config';
import { getClickUpListsMap, ExistingThreadTask } from '../firestore/db';
import { saveTrace } from '../firestore/traces';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { computeStateConditionalSubstrate } from '../platform/state-conditional-substrate';
import { computeVersionSubstrate } from './substrate-versions';
import * as logger from 'firebase-functions/logger';
import { parseJsonFromClaude } from '../utils/parse-json';
import { getConfig } from '../firestore/config';
import type Anthropic from '@anthropic-ai/sdk';
import type { ModeId } from '../modes/schema';
import { org, ex, zone } from '../profile/settings';
import { sayWhen } from '../platform/local-time';

const MeetingRequestSchema = z.object({
  durationMinutes: z.number().int().positive(),
  dateConstraints: z.string(),
  notes:           z.string(),
}).nullable();

const TaskSchema = z.object({
  title:       z.string().min(1),
  description: z.string(),
  priority:    z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  tags:        z.array(z.string()),
}).nullable();

const ClassificationSchema = z.object({
  action:         z.preprocess(
                    (v) => (v === 'alert' ? 'monitor' : v),
                    z.enum(['create', 'edit', 'monitor']),
                  ),
  taskId:         z.string().nullable().optional(),
  list:           z.string().nullable(),
  task:           TaskSchema,
  reasoning:      z.string(),
  confidence:     z.enum(['high', 'medium', 'low']),
  meetingRequest: MeetingRequestSchema.optional().default(null),
  thread_context: z.enum([
    'new-thread',
    'continuation-active-ticket',
    'new-request-on-resolved-thread',
    'clarification-on-active-ticket',
  ]).optional(),
  references_resolved_ticket_id: z.string().nullable().optional(),
  urgencyTier:    z.enum(['low', 'medium', 'high']).optional(),
  suggested_mode: z.enum([
    'answer_question', 'schedule_meeting', 'decline_politely', 'deliver_bad_news',
    'acknowledge_receipt', 'request_clarification', 'provide_update', 'confirm_decision',
  ]).optional(),
});

const TaskGenerationSchema = z.object({
  title:       z.string().min(1),
  description: z.string(),
  priority:    z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  tags:        z.array(z.string()),
});

export interface MeetingRequest {
  durationMinutes: number;
  dateConstraints: string;
  notes:           string;
}

export type ThreadContext =
  | 'new-thread'
  | 'continuation-active-ticket'
  | 'new-request-on-resolved-thread'
  | 'clarification-on-active-ticket';

export interface ClassificationResult {
  action:         'create' | 'edit' | 'monitor';
  label:          RupertLabel;
  list:           ListKey | null;
  task: {
    title:       string;
    description: string;
    priority:    1 | 2 | 3 | 4;
    tags:        string[];
  } | null;
  taskId?:        string;
  reasoning:      string;
  confidence:     'high' | 'medium' | 'low';
  meetingRequest: MeetingRequest | null;
  thread_context?: ThreadContext;
  references_resolved_ticket_id?: string | null;
  urgencyTier?:   'low' | 'medium' | 'high';
  suggested_mode?: ModeId;
}

export interface ClaudeCallMeta {
  prompt:       string;
  rawResponse:  string;
  model:        string;
  modelUsed:    string;
  inputTokens:  number;
  outputTokens: number;
  latencyMs:    number;
}

export async function callClassifierViaSwarm(
  params: {
    model:           string;
    max_tokens:      number;
    system:          string;
    messages:        Array<{ role: 'user'; content: string }>;
    substrateExtras?: Record<string, string>;
  },
  fallbackModel?: string,
): Promise<{ response: Anthropic.Message; meta: ClaudeCallMeta }> {
  const cfg       = await getConfig();
  const DELAYS    = cfg.claudeRetryDelaysMs;
  const startedAt = Date.now();
  const user      = params.messages[0]?.content ?? '';
  let modelUsed   = params.model;
  let swarmResp: Awaited<ReturnType<typeof swarmLLM>> | undefined;

  const doCall = (model: string) => swarmLLM({
    intent:    'classify',
    surfaceId: 'pm.classifier-v1',
    system:    params.system,
    user,
    model:     anthropicModelToCanonical(model),
    pinModel:  true,
    maxTokens: params.max_tokens,
    substrate: {
      classification_model_anthropic: model,
      config_field:                   'classificationModel',
      ...(params.substrateExtras ?? {}),
    },
  });

  for (let attempt = 0; attempt <= DELAYS.length; attempt++) {
    try {
      swarmResp = await doCall(params.model);
      modelUsed = params.model;
      break;
    } catch (err: any) {
      const errMsg = String(err?.message ?? '');
      const isOverloaded =
        err?.status === 529 ||
        /overloaded_error|529|Overloaded/i.test(errMsg);

      if (isOverloaded && attempt < DELAYS.length) {
        const delay = DELAYS[attempt];
        logger.warn(`Claude overloaded on ${params.model} (attempt ${attempt + 1}), retrying in ${delay / 1000}s (via the lens)`);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }

      if (isOverloaded && fallbackModel) {
        logger.warn(`Claude ${params.model} persistently overloaded, falling back to ${fallbackModel} (via the lens)`);
        try {
          swarmResp = await doCall(fallbackModel);
          modelUsed = fallbackModel;
          break;
        } catch (_fallbackErr: any) {
          throw new Error(`Claude API is temporarily overloaded (tried ${params.model} and ${fallbackModel}). Please try again in a minute.`);
        }
      }

      if (isOverloaded) throw new Error('Claude API is temporarily overloaded. Please try again in a minute.');
      throw err;
    }
  }

  if (!swarmResp) throw new Error('Unexpected exit from classifier retry loop');

  const response: Anthropic.Message = {
    id:           'swarm-' + (swarmResp.correlationId || String(Date.now())),
    type:         'message',
    role:         'assistant',
    model:        swarmResp.model,
    content:      swarmResp.content as Anthropic.Message['content'],
    stop_reason:  swarmResp.stop_reason as Anthropic.Message['stop_reason'],
    stop_sequence: null,
    usage:        swarmResp.usage as Anthropic.Message['usage'],
  };
  const rawResponse = response.content[0]?.type === 'text' ? response.content[0].text : '';

  return {
    response,
    meta: {
      prompt:       user,
      rawResponse,
      model:        params.model,
      modelUsed,
      inputTokens:  swarmResp.usage.input_tokens ?? 0,
      outputTokens: swarmResp.usage.output_tokens ?? 0,
      latencyMs:    Date.now() - startedAt,
    },
  };
}

export async function classifyEmail(
  email:            ParsedEmail,
  existingTask?:    ExistingThreadTask | null,
  threadTaskStatus?: 'open' | 'closed',
): Promise<ClassificationResult> {
  const cfg = await getConfig();
  const { system, user, priorTurnCount, senderBrandSingleList, compactionRatio, compactionMode } = await buildClassificationPrompt(email, existingTask, threadTaskStatus);

  const [stateConditional, versionSubstrate] = await Promise.all([
    computeStateConditionalSubstrate(email, existingTask?.taskId),
    computeVersionSubstrate(system, user),
  ]);
  const substrateExtras = {
    ...stateConditional,
    ...versionSubstrate,
    prior_thread_turns_included: String(priorTurnCount),
    ...(compactionMode ? {
      'thread.compaction_mode':  compactionMode,
      'thread.compaction_ratio': String(compactionRatio ?? 1),
    } : {}),
  };

  const { response, meta } = await callClassifierViaSwarm(
    {
      model:      cfg.classificationModel,
      max_tokens: 1024,
      system:     system,
      messages:   [{ role: 'user', content: user }],
      substrateExtras,
    },
    cfg.chatModel,
  );

  const raw = response.content[0];
  if (raw?.type !== 'text') throw new Error('Unexpected response type from Claude');

  let parsed = parseClassificationResponse(raw.text);

  if (cfg.emailReflectionEnabled) {
    parsed = await _reflectClassification(parsed, email.subject, email.body ?? '');
  }

  let validatedList = validateList(parsed.list, email.sender.brand);

  if (senderBrandSingleList
      && (parsed.action === 'create' || parsed.action === 'edit')
      && validatedList !== senderBrandSingleList) {
    logger.info('List locked to single-list brand — auto-assigning', {
      brand: email.sender.brand, was: validatedList, now: senderBrandSingleList,
    });
    validatedList = senderBrandSingleList as ListKey;
  }

  const label: RupertLabel =
    parsed.action === 'create' ? 'created' :
    parsed.action === 'edit'   ? 'edited'  :
    'monitor';

  logger.info('Email classified', {
    messageId:  email.messageId,
    subject:    email.subject,
    sender:     email.fromEmail,
    action:     parsed.action,
    list:       validatedList,
    confidence: parsed.confidence,
  });

  const result: ClassificationResult = {
    action:         parsed.action,
    label,
    list:           validatedList,
    task:           parsed.task,
    ...(parsed.taskId ? { taskId: parsed.taskId } : {}),
    reasoning:      parsed.reasoning,
    confidence:     parsed.confidence,
    meetingRequest: parsed.meetingRequest ?? null,
    ...(parsed.thread_context ? { thread_context: parsed.thread_context as ThreadContext } : {}),
    ...(parsed.references_resolved_ticket_id !== undefined
      ? { references_resolved_ticket_id: parsed.references_resolved_ticket_id ?? null }
      : {}),
    ...(parsed.urgencyTier ? { urgencyTier: parsed.urgencyTier } : {}),
    ...(parsed.suggested_mode ? { suggested_mode: parsed.suggested_mode as ModeId } : {}),
  };

  await saveTrace({
    type:         'classification',
    messageId:    email.messageId,
    subject:      email.subject,
    fromEmail:    email.fromEmail,
    model:        meta.model,
    modelUsed:    meta.modelUsed,
    promptPreview: meta.prompt.slice(0, 400),
    prompt:       meta.prompt,
    rawResponse:  meta.rawResponse,
    result,
    inputTokens:  meta.inputTokens,
    outputTokens: meta.outputTokens,
    latencyMs:    meta.latencyMs,
  });

  return result;
}

export async function generateTaskForList(
  email: ParsedEmail,
  list: ListKey,
  guidance?: string,
  existing?: {
    reasoning?: string;
    task?: { title?: string; description?: string; priority?: number; tags?: string[] } | null;
  },
  traceCtx?: { classificationId?: string }
): Promise<{ title: string; description: string; priority: 1|2|3|4; tags: string[] }> {
  const listsMap = await getClickUpListsMap();
  const listName = listsMap[list]?.displayName ?? LIST_DISPLAY_NAMES[list] ?? list;

  const recentBody = stripReplyQuotes(email.body).slice(0, 2000);

  const existingContext = existing?.reasoning || existing?.task
    ? [
        existing.reasoning
          ? `**Rupert's analysis:** ${existing.reasoning}`
          : '',
        existing.task?.title
          ? `**Draft title:** ${existing.task.title}`
          : '',
        existing.task?.description
          ? `**Draft description:** ${existing.task.description}`
          : '',
      ].filter(Boolean).join('\n')
    : '';

  const system = `You are Rupert, creating a ClickUp task for ${org.name}.

Return only JSON — no explanation, no markdown fences:

{
  "title": string,         // imperative verb phrase, max 80 chars, e.g. "${ex.ticketTitle}"
  "description": string,   // 2-4 sentences: what needs doing, why, any key details. Do NOT say "email flagged as ambiguous".
  "priority": 1 | 2 | 3 | 4,  // 1=urgent 2=high 3=normal 4=low
  "tags": string[]         // e.g. ["compliance", "content-update", "${ex.ticketTag}"]
}`;

  const user = `A team member reviewed an email and has decided it needs a ticket in the "${listName}" list.
${guidance ? `\nTeam guidance: "${guidance}"\n` : ''}
**Subject:** ${email.subject}
**From:** ${email.from}
**Date:** ${sayWhen(email.date, zone, 'full', email.date)}
**Body (most recent message only):**
${recentBody}
${existingContext ? `\n${existingContext}\n` : ''}
Create a clear, actionable ClickUp task using all available context above.`;

  const model = 'claude-haiku-5-5';
  const startedAt = Date.now();
  const swarmResp = await swarmLLM({
    intent:    'ticket-generation',
    surfaceId: 'pm.ticket-generator-v1',
    system,
    user,
    model:     anthropicModelToCanonical(model),
    maxTokens: 1024,
    substrate: {
      'classification_model_anthropic': model,
      'list':                           list,
      'has_guidance':                   guidance ? 'true' : 'false',
      'has_existing_task':              (existing?.task || existing?.reasoning) ? 'true' : 'false',
    },
  });

  const response: Anthropic.Message = {
    id:           'swarm-' + (swarmResp.correlationId || String(Date.now())),
    type:         'message',
    role:         'assistant',
    model:        swarmResp.model,
    content:      swarmResp.content as Anthropic.Message['content'],
    stop_reason:  swarmResp.stop_reason as Anthropic.Message['stop_reason'],
    stop_sequence: null,
    usage:        swarmResp.usage as Anthropic.Message['usage'],
  };
  const meta: ClaudeCallMeta = {
    prompt:       user,
    rawResponse:  response.content[0]?.type === 'text' ? response.content[0].text : '',
    model,
    modelUsed:    model,
    inputTokens:  swarmResp.usage.input_tokens,
    outputTokens: swarmResp.usage.output_tokens,
    latencyMs:    swarmResp.swarm_mediation_latency_ms ?? (Date.now() - startedAt),
  };

  const raw = response.content[0];
  if (raw?.type !== 'text') throw new Error('Unexpected response type from Claude');

  const zodResult = TaskGenerationSchema.safeParse(parseJsonFromClaude(raw.text));
  if (!zodResult.success) {
    const flat = zodResult.error.flatten();
    logger.error('Zod validation failed on task generation response', { flat });
    throw new Error(`Claude task generation failed schema validation: ${JSON.stringify(flat.fieldErrors)}`);
  }
  const result = zodResult.data;

  await saveTrace({
    type:              'ticket_generation',
    messageId:         email.messageId,
    classificationId:  traceCtx?.classificationId,
    subject:           email.subject,
    fromEmail:         email.fromEmail,
    list:              list as string,
    guidance,
    existingReasoning: existing?.reasoning,
    model:             meta.model,
    modelUsed:         meta.modelUsed,
    promptPreview:     meta.prompt.slice(0, 400),
    prompt:            meta.prompt,
    rawResponse:       meta.rawResponse,
    result,
    inputTokens:       meta.inputTokens,
    outputTokens:      meta.outputTokens,
    latencyMs:         meta.latencyMs,
  });

  return result;
}

async function _reflectClassification(
  firstPass: z.infer<typeof ClassificationSchema>,
  emailSubject: string,
  emailBody: string,
): Promise<z.infer<typeof ClassificationSchema>> {
  const reflectionPrompt =
    `You are reviewing an email classification for correctness.\n\n` +
    `Email subject: "${emailSubject}"\n` +
    `Email body (first 500 chars): "${emailBody.slice(0, 500)}"\n\n` +
    `First-pass classification:\n${JSON.stringify(firstPass, null, 2)}\n\n` +
    `Review the classification:\n` +
    `1. Is the action ("create" / "edit" / "monitor") correct?\n` +
    `2. Is the list routing correct given the email content?\n` +
    `3. Is the confidence level accurate?\n` +
    `4. Are there any issues with the task title or description?\n\n` +
    `If everything looks correct, return the classification unchanged.\n` +
    `If you found issues, return a corrected classification.\n\n` +
    `Return only JSON — no prose, no fences. Same schema as input.`;

  try {
    const model = 'claude-haiku-5-5';
    const response = await swarmLLM({
      intent:    'classifier-reflection',
      surfaceId: 'pm.classifier-reflection-v1',
      system:    'You are reviewing an email classification for correctness. Return only JSON — no prose, no code fences.',
      user:      reflectionPrompt,
      model:     anthropicModelToCanonical(model),
      maxTokens: 1024,
      substrate: {
        'classification_model_anthropic': model,
        'first_pass.action':              firstPass.action,
        'first_pass.confidence':          firstPass.confidence,
      },
    });

    const raw = response.content[0];
    if (!raw || raw.type !== 'text' || !('text' in raw)) return firstPass;

    const validated = ClassificationSchema.safeParse(parseJsonFromClaude(raw.text));
    if (!validated.success) {
      logger.warn('Email reflection: Zod validation failed — using first-pass', {
        error: validated.error.flatten(),
      });
      return firstPass;
    }

    const changed = JSON.stringify(validated.data) !== JSON.stringify(firstPass);
    logger.info('Email reflection: applied', { changed, subject: emailSubject });
    return validated.data;
  } catch (err: any) {
    logger.warn('Email reflection: failed — using first-pass', { err: err?.message });
    return firstPass;
  }
}

function stripReplyQuotes(body: string): string {
  const lines = body.split('\n');
  const result: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    if (
      /^-{3,}\s*(original message|forwarded message)\s*-{3,}/i.test(trimmed) ||
      /^_{3,}/.test(trimmed) ||
      /^On .+ wrote:$/.test(trimmed) ||
      /^From:\s+.+\s+Sent:\s+/i.test(trimmed)
    ) break;

    if (trimmed.startsWith('>')) continue;

    result.push(line);
  }

  return result.join('\n').trim();
}

function parseClassificationResponse(raw: string): z.infer<typeof ClassificationSchema> {
  const parsed   = parseJsonFromClaude(raw);
  const result   = ClassificationSchema.safeParse(parsed);
  if (!result.success) {
    const flat = result.error.flatten();
    logger.error('Zod validation failed on classification response', { flat });
    throw new Error(`Claude classification failed schema validation: ${JSON.stringify(flat.fieldErrors)}`);
  }
  return result.data;
}

function validateList(list: string | null, _brand: string): ListKey | null {
  if (!list) return null;
  return list as ListKey;
}
