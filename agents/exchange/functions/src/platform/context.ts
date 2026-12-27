/**
 * Correlation context library — propagates correlationId + runMode across async
 * boundaries using AsyncLocalStorage. Every entry point calls withContext() to
 * establish the span; all code downstream reads/tags automatically.
 *
 * runMode semantics:
 *   production  — live system, real notifications, real Firestore writes
 *   test        — triggered by a test harness; GChat + FCM go to test targets or are suppressed
 *   eval        — automated evaluation run; writes to Firestore but never notifies operator
 *   replay      — deterministic replay of a past trace; read-only, no side effects
 */

import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';

export type RunMode = 'production' | 'test' | 'eval' | 'replay';

export interface RunContext {
  correlationId:  string;
  runMode:        RunMode;
  runModeReason?: string;
  entryPoint:     string;
  startedAt:      string;
}

const _storage = new AsyncLocalStorage<RunContext>();

export function withContext<T>(ctx: RunContext, fn: () => Promise<T>): Promise<T> {
  return _storage.run(ctx, fn);
}

export function getContext(): RunContext | undefined {
  return _storage.getStore();
}

export function newCorrelationId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

// Auto-tags a plain object with correlationId + runMode from the active context.
// Pass-through (no mutation) when no context is active.
export function taggedWrite(data: Record<string, unknown>): Record<string, unknown> {
  const ctx = _storage.getStore();
  if (!ctx) return data;
  return { ...data, correlationId: ctx.correlationId, runMode: ctx.runMode };
}

// ── HTTP propagation ──────────────────────────────────────────────────────────

// Adds context headers to an outgoing request header map.
export function injectContext(headers: Record<string, string>): Record<string, string> {
  const ctx = _storage.getStore();
  if (!ctx) return headers;
  return {
    ...headers,
    'x-rupert-correlation-id': ctx.correlationId,
    'x-rupert-run-mode':       ctx.runMode,
  };
}

// Reads context from incoming headers — used at entry points that receive
// forwarded requests (e.g. swarm webhook calling back into RupertLife).
export function extractContext(
  headers: Record<string, string | string[] | undefined>,
): Partial<RunContext> {
  const correlationId = first(headers['x-rupert-correlation-id'])?.trim() || undefined;
  const raw           = first(headers['x-rupert-run-mode'])?.trim() ?? '';
  const runMode       = isRunMode(raw) ? raw : undefined;
  return { correlationId, runMode };
}

// Resolve runMode from incoming headers, with authority check.
// Only agents in trustedTestAgents can declare test/eval/replay mode.
export function resolveRunMode(
  headers: Record<string, string | string[] | undefined>,
  agentId?: string,
  trustedTestAgents = ['rupert-pm', 'rupert-life', 'rupert-exchange'],
): { runMode: RunMode; runModeReason: string } {
  const declared = first(headers['x-rupert-run-mode'])?.trim() ?? '';
  if (isRunMode(declared) && declared !== 'production') {
    if (!agentId || trustedTestAgents.includes(agentId)) {
      return { runMode: declared, runModeReason: 'header:x-rupert-run-mode' };
    }
    return { runMode: 'production', runModeReason: `test-mode-rejected:untrusted-agent:${agentId}` };
  }
  return { runMode: 'production', runModeReason: 'default' };
}

// ── Notification routing ──────────────────────────────────────────────────────

// Returns the GChat webhook URL to use for the current run mode.
// In test mode: uses testWebhookUrl if provided, otherwise suppresses (returns undefined).
export function resolveGChatTarget(
  prodWebhookUrl:  string | undefined,
  testWebhookUrl?: string | undefined,
): string | undefined {
  const ctx = _storage.getStore();
  if (ctx?.runMode === 'test' || ctx?.runMode === 'eval') {
    return testWebhookUrl ?? undefined;
  }
  return prodWebhookUrl;
}

// Prefixes FCM notification title with [TEST] in non-production runs.
export function resolveFcmPayload<T extends { title: string }>(payload: T): T {
  const ctx = _storage.getStore();
  if (ctx?.runMode && ctx.runMode !== 'production') {
    return { ...payload, title: `[${ctx.runMode.toUpperCase()}] ${payload.title}` };
  }
  return payload;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function isRunMode(v: string): v is RunMode {
  return v === 'production' || v === 'test' || v === 'eval' || v === 'replay';
}

function first(v: string | string[] | undefined): string | undefined {
  if (Array.isArray(v)) return v[0];
  return v;
}
