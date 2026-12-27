import * as logger from 'firebase-functions/logger';
import type Anthropic from '@anthropic-ai/sdk';
import { getContext, newCorrelationId, type RunMode } from './context';
import { anthropicModelToCanonical, canonicalToAnthropicModel, lensCall, lensReachable, describeLensFailure, callsClaudeDirectly, LensVendorError } from './lens-call';
import { checkSwarmIntent, forcedToolMissing, INTENT_SURFACE_MAP } from './swarm-intent-guard';
import { alarmTransition } from './alarm';

export { anthropicModelToCanonical, canonicalToAnthropicModel };

const DEFAULT_MODEL = 'claude-haiku-5-5';

export interface SwarmLLMOptions {
  intent:       string;
  system:       string;
  user?:        string;
  messages?:    Anthropic.MessageParam[];
  tools?:       Anthropic.Tool[];
  toolChoice?:  Anthropic.ToolChoice;
  surfaceId?:   string;
  substrate?:   Record<string, string | number | boolean | null | undefined>;
  model?:       string;
  pinModel?:    boolean;
  maxTokens?:   number;
  runMode?:     RunMode;
  correlationId?: string;
  timeoutMs?:   number;
}

export interface SwarmLLMResponse {
  content:          Anthropic.ContentBlock[];
  stop_reason:      string | null;
  usage:            { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  model:            string;
  surfaceId:        string;
  correlationId:    string;
  swarm_mediation_latency_ms?: number;
  eventId?:         string;
}

export class SwarmLLMClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code:   string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'SwarmLLMClientError';
  }
}

let _hadRecentFailure = false;

const SWARM_LLM_DISPATCH_TIMEOUT_MS = 60_000;

export function stripThinkingBlocks(content: Anthropic.ContentBlock[]): Anthropic.ContentBlock[] {
  if (!Array.isArray(content)) return content;
  const kept = content.filter(b => b?.type !== 'thinking' && b?.type !== 'redacted_thinking');
  return kept.length > 0 ? kept : content;
}

function assertWellFormed(opts: SwarmLLMOptions): void {
  const hasMessages = Array.isArray(opts.messages) && opts.messages.length > 0;
  if (!opts.system) throw new SwarmLLMClientError(400, 'invalid-request', 'system required (empty rejected — fidelity invariant)');
  if (!hasMessages && !opts.user) throw new SwarmLLMClientError(400, 'invalid-request', 'one of (user, messages) required');
  if (hasMessages && opts.user) throw new SwarmLLMClientError(400, 'invalid-request', 'user and messages are mutually exclusive');
}

export async function swarmLLM(opts: SwarmLLMOptions): Promise<SwarmLLMResponse> {
  const intentCheck = checkSwarmIntent(opts.intent, opts.surfaceId);
  if (!intentCheck.ok) {
    logger.warn('swarmLLM: dispatch-hygiene check failed — dispatching anyway', {
      intent: opts.intent, surfaceId: opts.surfaceId, reason: intentCheck.reason,
    });
  }

  const ctx = getContext();
  const runMode       = opts.runMode       ?? ctx?.runMode       ?? 'production';
  const correlationId = opts.correlationId ?? ctx?.correlationId ?? newCorrelationId('swarm-llm');

  const surfaceId = opts.surfaceId ?? INTENT_SURFACE_MAP[opts.intent];
  if (!surfaceId) {
    throw new SwarmLLMClientError(400, 'unknown-intent', `unknown intent '${opts.intent}' — not in INTENT_SURFACE_MAP`);
  }
  assertWellFormed(opts);

  try {
    const res = await lensCall(surfaceId, {
      intent:        opts.intent,
      system:        opts.system,
      user:          opts.messages?.length ? undefined : opts.user,
      messages:      opts.messages?.length ? opts.messages : undefined,
      tools:         opts.tools,
      toolChoice:    opts.toolChoice,
      model:         opts.model ? canonicalToAnthropicModel(opts.model) : DEFAULT_MODEL,
      pinModel:      opts.pinModel,
      maxTokens:     opts.maxTokens,
      substrate:     opts.substrate,
      correlationId,
      runMode,
      timeoutMs:     opts.timeoutMs ?? SWARM_LLM_DISPATCH_TIMEOUT_MS,
      callSiteDepth: 1,
    });

    const content = stripThinkingBlocks(res.content);
    if (forcedToolMissing(opts.toolChoice, content)) {
      logger.warn('swarmLLM: forced tool_choice returned no tool_use — caller will hit its safe default', {
        intent: opts.intent, surfaceId,
        tool: (opts.toolChoice as { name?: string } | undefined)?.name, correlationId,
      });
    }
    if (_hadRecentFailure) await recordLensOutcome(true, { correlationId });
    _hadRecentFailure = false;

    return {
      content,
      stop_reason:   res.stop_reason,
      usage:         res.usage,
      model:         res.model,
      surfaceId,
      correlationId: res.correlationId,
      swarm_mediation_latency_ms: res.durationMs,
      eventId:       res.eventId,
    };
  } catch (err: any) {
    // Anthropic answered with a refusal: that is this call's failure, not an outage.
    if (err instanceof LensVendorError || (callsClaudeDirectly() && typeof err?.status === 'number')) throw err;
    logger.error('swarmLLM: lens call failed', {
      surfaceId, intent: opts.intent, correlationId, err: err?.message?.slice?.(0, 200), status: err?.status, code: err?.code,
      stage: err?.stage, elapsedMs: err?.elapsedMs, instanceAgeMs: err?.instanceAgeMs, details: err?.details,
    });
    _hadRecentFailure = true;
    await recordLensOutcome(false, { surfaceId, correlationId, err });
    throw err;
  }
}

const OUTAGE_ALERT_THROTTLE_MS = 10 * 60 * 1000;
const OUTAGE_ALERT_DOC         = 'swarm-fallback';

interface LensOutcome { surfaceId?: string; correlationId: string; err?: unknown }

async function recordLensOutcome(ok: boolean, o: LensOutcome): Promise<void> {
  try {
    const { db, admin } = await import('../firestore/admin');
    const ref = db.collection('systemAlerts').doc(OUTAGE_ALERT_DOC);
    const ts = admin.firestore.FieldValue.serverTimestamp();

    const decided = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? (snap.data() as any) : {};
      const d = alarmTransition(
        { state: data.state, consecutiveRed: data.consecutiveRed, lastAlertedAtMs: data.lastAlertedAt?.toMillis?.() },
        !ok, Date.now(), undefined, OUTAGE_ALERT_THROTTLE_MS,
      );
      if (ok && d.action === 'none' && !(data.consecutiveRed > 0)) return null;
      const suppressed = data.suppressedCount ?? 0;
      tx.set(ref, {
        state:          d.state,
        consecutiveRed: d.consecutiveRed,
        ...(ok ? {} : {
          lastFailureAt: ts,
          lastSurface:   o.surfaceId ?? null,
          lastError:     String((o.err as Error)?.message ?? o.err ?? '').slice(0, 300),
        }),
        ...(d.setAlertedAt ? { lastAlertedAt: ts, suppressedCount: 0 } : {}),
        ...(!ok && d.state === 'degraded' && !d.setAlertedAt ? { suppressedCount: suppressed + 1 } : {}),
        ...(d.action === 'recovered' ? { recoveredAt: ts } : {}),
      }, { merge: true });
      return { action: d.action, suppressed };
    });
    if (!decided || decided.action === 'none') return;

    const { sendSystemAlert } = await import('../gchat/notify');
    if (decided.action === 'alert') {
      const { title, lead } = describeLensFailure(o.err);
      const errMsg = (o.err as Error)?.message ?? '';
      await sendSystemAlert(
        title,
        `${lead} This is the second ${callsClaudeDirectly() ? 'model' : 'lens'} call in a row to fail. PM has no fallback: emails go to the review queue ` +
        `with the error, and chat, tickets and drafts fail until it's back.\n\n` +
        `Surface: ${o.surfaceId ?? 'the recovery probe'}\n` +
        `Error: ${(errMsg || 'unreachable').slice(0, 160)}\n\n` +
        `Repeat failures for the next 10 min are suppressed; a recovery alert fires when ${callsClaudeDirectly() ? 'Claude' : 'the lens'} is back.`,
        'critical',
      );
      logger.warn('swarmLLM: outage alert dispatched', { surfaceId: o.surfaceId, correlationId: o.correlationId });
    } else {
      await sendSystemAlert(
        'PM LLM calls restored',
        `PM can reach ${callsClaudeDirectly() ? 'Claude' : 'the lens'} again.` +
        (decided.suppressed ? `\n\n~${decided.suppressed} further call(s) failed during the outage.` : ''),
        'info',
      );
      logger.info('swarmLLM: recovery alert dispatched', { correlationId: o.correlationId });
    }
  } catch (e: any) {
    logger.warn('swarmLLM: failed to record the lens outcome', { err: e?.message });
  }
}

const LENS_PROBE_TIMEOUT_MS = 35 * 1000;

export async function probeAndRecoverSwarmChannel(): Promise<void> {
  try {
    const { db } = await import('../firestore/admin');
    const snap = await db.collection('systemAlerts').doc(OUTAGE_ALERT_DOC).get();
    const data = snap.exists ? (snap.data() as any) : {};
    const degraded = data.state === 'degraded';
    if (!degraded && !(data.consecutiveRed > 0)) return;

    const correlationId = newCorrelationId('probe');
    if (await lensReachable(LENS_PROBE_TIMEOUT_MS)) {
      await recordLensOutcome(true, { correlationId });
      logger.info('probeAndRecoverSwarmChannel: lens reachable — streak cleared', { correlationId, degraded });
    } else if (!degraded) {
      await recordLensOutcome(false, { correlationId, err: new Error(callsClaudeDirectly() ? 'the recovery probe got no answer from Claude' : 'the recovery probe could not read the lens contract') });
      logger.info('probeAndRecoverSwarmChannel: unreachable after a failed call — second red', { correlationId });
    } else {
      logger.info('probeAndRecoverSwarmChannel: still unreachable — leaving degraded', { correlationId });
    }
  } catch (e: any) {
    logger.warn('probeAndRecoverSwarmChannel: probe failed', { err: e?.message });
  }
}
