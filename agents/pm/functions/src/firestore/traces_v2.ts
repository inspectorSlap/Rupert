import { z } from 'zod';
import * as logger from 'firebase-functions/logger';
import { db } from './admin';
import { withContext, newCorrelationId, type RunContext } from '../platform/context';
import { settings } from '../profile/settings';

export const RunModeSchema = z.enum(['production', 'test', 'eval', 'replay']);

export const TraceV2Schema = z.object({
  correlationId:  z.string().min(1),
  projectId:      z.enum(['rupert-life', 'rupert-pm', 'rupert-exchange']),
  runMode:        RunModeSchema,
  runModeReason:  z.string().optional(),

  entryPoint:     z.string().min(1),
  status:         z.enum(['ok', 'error', 'timeout']),

  startedAt:      z.string().datetime(),
  endedAt:        z.string().datetime(),
  durationMs:     z.number().nonnegative(),

  llm: z.object({
    model:            z.string(),
    inputTokens:      z.number().nonnegative(),
    outputTokens:     z.number().nonnegative(),
    cacheReadTokens:  z.number().nonnegative(),
    cacheWriteTokens: z.number().nonnegative(),
    estimatedCostUsd: z.number().nonnegative(),
    durationMs:       z.number().nonnegative(),
    apiKey:           z.enum([settings.deployment.lensKeyName, 'personal']).optional(),
  }).optional(),

  context: z.object({
    trigger:   z.string().optional(),
    messageId: z.string().optional(),
    subject:   z.string().optional(),
    fromEmail: z.string().optional(),
  }).optional(),

  tags: z.array(z.string()),

  error: z.object({
    message: z.string(),
    code:    z.string().optional(),
  }).optional(),

  summary: z.string().max(200).optional(),
});

export type TraceV2 = z.infer<typeof TraceV2Schema>;
export type RunMode  = z.infer<typeof RunModeSchema>;

export async function saveTraceV2(trace: TraceV2): Promise<void> {
  const parsed = TraceV2Schema.safeParse(trace);
  if (!parsed.success) {
    logger.warn('saveTraceV2: invalid trace — dropping', { issues: parsed.error.issues, entryPoint: trace.entryPoint });
    return;
  }
  try {
    const sanitized = JSON.parse(JSON.stringify(parsed.data));
    await db.collection('tracesV2').add(sanitized);
  } catch (err: any) {
    logger.error('saveTraceV2 failed', { entryPoint: trace.entryPoint, err: err?.message });
  }
}

export interface SpanOptions {
  entryPoint:    string;
  projectId:     TraceV2['projectId'];
  runMode:       RunMode;
  runModeReason?: string;
  context?:      TraceV2['context'];
  tags?:         string[];
  correlationId?: string;
  summary?:      string;
}

export async function runSpan<T>(opts: SpanOptions, fn: () => Promise<T>): Promise<T> {
  const correlationId = opts.correlationId ?? newCorrelationId(opts.projectId.replace('rupert-', ''));
  const startedAt     = new Date().toISOString();
  const startMs       = Date.now();

  const ctx: RunContext = {
    correlationId,
    runMode:       opts.runMode,
    runModeReason: opts.runModeReason,
    entryPoint:    opts.entryPoint,
    startedAt,
  };

  let ok            = false;
  let capturedError: any;

  try {
    const result = await withContext(ctx, fn);
    ok = true;
    return result;
  } catch (err) {
    capturedError = err;
    throw err;
  } finally {
    const endedAt  = new Date().toISOString();
    const durationMs = Date.now() - startMs;

    saveTraceV2({
      correlationId,
      projectId:     opts.projectId,
      runMode:       opts.runMode,
      runModeReason: opts.runModeReason,
      entryPoint:    opts.entryPoint,
      status:        ok ? 'ok' : 'error',
      startedAt,
      endedAt,
      durationMs,
      context:  opts.context,
      tags:     opts.tags ?? [],
      summary:  opts.summary,
      ...(capturedError ? {
        error: {
          message: capturedError?.message ?? String(capturedError),
          code:    capturedError?.code,
        },
      } : {}),
    }).catch(e => logger.warn('runSpan: saveTraceV2 failed', { err: e?.message }));
  }
}
