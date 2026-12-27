import { z } from 'zod';
import { ParsedEmail } from '../gmail/reader';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { saveTrace } from '../firestore/traces';
import { parseJsonFromClaude } from '../utils/parse-json';
import * as logger from 'firebase-functions/logger';
import { buildTicketDescriptionPrompt, buildCommentPrompt } from './ticket-prompts';

const TicketDescriptionSchema = z.object({
  what:          z.string(),
  action_needed: z.string(),
  context:       z.string().optional(),
});

const TicketCommentSchema = z.object({
  comment: z.string(),
});

export interface TicketDescription {
  what:          string;
  action_needed: string;
  context?:      string;
}

export interface TicketComment {
  comment: string;
}

export async function writeTicketDescription(
  email:        ParsedEmail,
  listName:     string,
  traceCtx?:    { classificationId?: string },
): Promise<TicketDescription> {
  const { system, user } = buildTicketDescriptionPrompt(email, listName);

  const model = 'claude-haiku-5-5';
  const startedAt = Date.now();
  const response = await swarmLLM({
    intent:    'ticket-description',
    surfaceId: 'pm.ticket-description-v1',
    system,
    user,
    model:     anthropicModelToCanonical(model),
    maxTokens: 512,
    substrate: {
      'classification_model_anthropic': model,
      'list':                           listName,
    },
  });

  const raw = response.content[0];
  if (!raw || raw.type !== 'text' || !('text' in raw)) {
    throw new Error('Unexpected response type from ticket-writer');
  }

  const zodResult = TicketDescriptionSchema.safeParse(parseJsonFromClaude(raw.text));
  if (!zodResult.success) {
    const flat = zodResult.error.flatten();
    logger.error('Zod validation failed on ticket description', { flat });
    throw new Error(`Ticket description failed schema validation: ${JSON.stringify(flat.fieldErrors)}`);
  }

  const result = zodResult.data;

  await saveTrace({
    type:             'ticket_description',
    messageId:        email.messageId,
    classificationId: traceCtx?.classificationId,
    subject:          email.subject,
    fromEmail:        email.fromEmail,
    list:             listName,
    model,
    modelUsed:        model,
    promptPreview:    user.slice(0, 400),
    prompt:           user,
    rawResponse:      raw.text,
    result,
    inputTokens:      response.usage.input_tokens,
    outputTokens:     response.usage.output_tokens,
    latencyMs:        response.swarm_mediation_latency_ms ?? (Date.now() - startedAt),
  });

  return result;
}

export async function writeTicketComment(
  email:      ParsedEmail,
  taskTitle:  string,
  traceCtx?:  { classificationId?: string },
): Promise<TicketComment> {
  const { system, user } = buildCommentPrompt(email, taskTitle);

  const model = 'claude-haiku-5-5';
  const startedAt = Date.now();
  const response = await swarmLLM({
    intent:    'ticket-comment',
    surfaceId: 'pm.ticket-comment-v1',
    system,
    user,
    model:     anthropicModelToCanonical(model),
    maxTokens: 256,
    substrate: {
      'classification_model_anthropic': model,
      'task_title':                     taskTitle.slice(0, 200),
    },
  });

  const raw = response.content[0];
  if (!raw || raw.type !== 'text' || !('text' in raw)) {
    throw new Error('Unexpected response type from ticket-writer');
  }

  const zodResult = TicketCommentSchema.safeParse(parseJsonFromClaude(raw.text));
  if (!zodResult.success) {
    const flat = zodResult.error.flatten();
    logger.error('Zod validation failed on ticket comment', { flat });
    throw new Error(`Ticket comment failed schema validation: ${JSON.stringify(flat.fieldErrors)}`);
  }

  const result = zodResult.data;

  await saveTrace({
    type:             'ticket_comment',
    messageId:        email.messageId,
    classificationId: traceCtx?.classificationId,
    subject:          email.subject,
    fromEmail:        email.fromEmail,
    taskTitle,
    model,
    modelUsed:        model,
    promptPreview:    user.slice(0, 400),
    prompt:           user,
    rawResponse:      raw.text,
    result,
    inputTokens:      response.usage.input_tokens,
    outputTokens:     response.usage.output_tokens,
    latencyMs:        response.swarm_mediation_latency_ms ?? (Date.now() - startedAt),
  });

  return result;
}

export function formatDescription(d: TicketDescription): string {
  const lines = [`**What:** ${d.what}`, `**Action needed:** ${d.action_needed}`];
  if (d.context) lines.push(`**Context:** ${d.context}`);
  return lines.join('\n');
}
