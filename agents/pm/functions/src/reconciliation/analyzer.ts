import { z } from 'zod';
import { createHash } from 'crypto';
import { ParsedEmail } from '../gmail/reader';
import { ExistingThreadTask, EmailDraftDoc } from '../firestore/db';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { getConfig } from '../firestore/config';
import { runSpan, RunMode } from '../firestore/traces_v2';
import { parseJsonFromClaude } from '../utils/parse-json';
import * as logger from 'firebase-functions/logger';
import {
  ReconciliationResult,
  ReconciliationEffect,
  ThreadContextState,
  PendingCondition,
} from './types';
import { formatThreadHistory } from './prompts';
import { buildReconciliationPrompt } from './prompts';
import { admin } from '../firestore/admin';
import { op } from '../profile/settings';

const PendingConditionSchema = z.object({
  waitingFor:    z.string(),
  branches:      z.array(z.record(z.string(), z.unknown())),
  defaultBranch: z.string().nullable().optional(),
});

const ReconciliationSchema = z.object({
  effect:             z.enum([
    `task-completed-by-${op.slug}`,
    `task-progress-by-${op.slug}`,
    `scope-changed-by-${op.slug}`,
    'clarification-provided',
    'thread-closed',
    'no-rupert-impact',
  ]),
  ticketAction:       z.enum(['close', 'comment', 'update-description', 'no-action']),
  pendingDraftAction: z.enum(['cancel', 'regenerate', 'no-action']),
  reasoning:          z.string(),
  confidence:         z.number().min(0).max(1),
  pendingConditions:  z.array(PendingConditionSchema).nullable().optional(),
  contextNote:        z.string().optional(),
});

export const AUTO_ACTION_CONFIDENCE_THRESHOLD = 0.75;

export async function getReconciliationAnalysis(
  outboundEmail:  ParsedEmail,
  threadState:    ThreadContextState,
  existingTask:   ExistingThreadTask,
  pendingDraft:   EmailDraftDoc | null,
  threadHistory:  ParsedEmail[],
  runMode:        RunMode = 'production',
): Promise<ReconciliationResult> {
  return runSpan(
    {
      entryPoint:    'reconciliation/analyze',
      projectId:     'rupert-pm',
      runMode,
      context:       { trigger: 'gmail-sent', messageId: outboundEmail.messageId },
      tags:          ['reconciliation', 'llm'],
    },
    async () => {
    const cfg = await getConfig();

    const historyText = formatThreadHistory([...threadHistory].reverse());
    const { system, user } = buildReconciliationPrompt(
      outboundEmail, existingTask, threadState, pendingDraft, historyText
    );

    let rawText      = '';
    let inputTokens  = 0;
    let outputTokens = 0;

    try {
      const model = cfg.chatModel ?? 'claude-sonnet-5';
      const response = await swarmLLM({
        intent:    'reconcile',
        surfaceId: 'pm.reconciliation-v1',
        system,
        user,
        model:     anthropicModelToCanonical(model),
        pinModel:  true,
        maxTokens: 1024,
        substrate: {
          'classification_model_anthropic': model,
          'has_existing_task':              existingTask ? 'true' : 'false',
          'thread_state':                   String(threadState ?? 'unknown'),
          'thread.has_pending_draft':       pendingDraft ? 'true' : 'false',
          'prompt_versions.reconciliation': createHash('sha1').update(system + user).digest('hex'),
        },
      });

      const firstBlock = response.content[0];
      rawText      = firstBlock && firstBlock.type === 'text' && 'text' in firstBlock ? firstBlock.text : '';
      inputTokens  = response.usage.input_tokens;
      outputTokens = response.usage.output_tokens;
    } catch (err: any) {
      logger.error('Reconciliation LLM call failed', { err: err?.message });
      throw err;
    }

    const parsed    = parseJsonFromClaude(rawText);
    const validated = ReconciliationSchema.parse(parsed);

    const result: ReconciliationResult = {
      effect:             validated.effect as ReconciliationEffect,
      ticketAction:       validated.ticketAction,
      pendingDraftAction: validated.pendingDraftAction,
      reasoning:          validated.reasoning,
      confidence:         validated.confidence,
      contextNote:        validated.contextNote,
    };

    if (validated.pendingConditions?.length) {
      const graceHours = (cfg as any).pendingConditionGraceHours ?? 48;
      const graceMs    = graceHours * 60 * 60 * 1000;
      result.pendingConditions = validated.pendingConditions.map(pc => ({
        ...pc,
        defaultBranchTriggersAt: admin.firestore.Timestamp.fromMillis(Date.now() + graceMs),
      })) as PendingCondition[];
    }

    logger.info('Reconciliation analysis complete', {
      threadId:    outboundEmail.threadId,
      effect:      result.effect,
      confidence:  result.confidence,
      willAutoAct: result.confidence >= AUTO_ACTION_CONFIDENCE_THRESHOLD,
      inputTokens,
      outputTokens,
    });

    return result;
  });
}
