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

export function taggedWrite(data: Record<string, unknown>): Record<string, unknown> {
  const ctx = _storage.getStore();
  if (!ctx) return data;
  return { ...data, correlationId: ctx.correlationId, runMode: ctx.runMode };
}

export function injectContext(headers: Record<string, string>): Record<string, string> {
  const ctx = _storage.getStore();
  if (!ctx) return headers;
  return {
    ...headers,
    'x-rupert-correlation-id': ctx.correlationId,
    'x-rupert-run-mode':       ctx.runMode,
  };
}

export function extractContext(
  headers: Record<string, string | string[] | undefined>,
): Partial<RunContext> {
  const correlationId = first(headers['x-rupert-correlation-id'])?.trim() || undefined;
  const raw           = first(headers['x-rupert-run-mode'])?.trim() ?? '';
  const runMode       = isRunMode(raw) ? raw : undefined;
  return { correlationId, runMode };
}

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

export function resolveFcmPayload<T extends { title: string }>(payload: T): T {
  const ctx = _storage.getStore();
  if (ctx?.runMode && ctx.runMode !== 'production') {
    return { ...payload, title: `[${ctx.runMode.toUpperCase()}] ${payload.title}` };
  }
  return payload;
}

function isRunMode(v: string): v is RunMode {
  return v === 'production' || v === 'test' || v === 'eval' || v === 'replay';
}

function first(v: string | string[] | undefined): string | undefined {
  if (Array.isArray(v)) return v[0];
  return v;
}
