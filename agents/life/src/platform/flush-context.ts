import { AsyncLocalStorage } from 'node:async_hooks';

export interface FlushCall {
  intent: string;
  correlationId: string;
  model: string;
  pathTaken: string;
  stopReason: string | null;
  durationMs: number;
  text: string;
  toolInput: unknown;
  error?: string;
}

export interface FlushSideEffect { seam: string; detail: Record<string, unknown> }

export interface FlushCtx {
  runId: string;
  calls: FlushCall[];
  suppressed: FlushSideEffect[];

  scratch: Record<string, any>;
}

const als = new AsyncLocalStorage<FlushCtx>();

export const flush = {

  async run<T>(runId: string, fn: () => Promise<T>): Promise<{ result: T | null; error: string | null; ctx: FlushCtx }> {
    const ctx: FlushCtx = { runId, calls: [], suppressed: [], scratch: {} };
    try {
      const result = await als.run(ctx, fn);
      return { result, error: null, ctx };
    } catch (err: any) {
      return { result: null, error: err?.message ?? String(err), ctx };
    }
  },
  active(): FlushCtx | undefined { return als.getStore(); },

  suppress(seam: string, detail: Record<string, unknown> = {}): boolean {
    const ctx = als.getStore();
    if (!ctx) return false;
    ctx.suppressed.push({ seam, detail });
    return true;
  },
};
