import { vi } from 'vitest';
import { HolonographClient } from '@holonograph/client';
import * as types from '@holonograph/types-public';
import type { LensCallDeps } from '../../src/platform/lens-call';
import { planJudges } from '../../src/judges/plan';
import { pmContract } from './contract';

type Block = Record<string, unknown>;

export type LensReply =
  | { content: Block[]; stopReason?: string; servedModel?: string; keyId?: string; tokens?: Record<string, number> }
  | { ok: false; error: { type: string; message: string; vendorErrorCode?: string; retryable: boolean }; vendorMetadata?: Record<string, unknown> }
  | { http: number; code?: string; error?: string }
  | { network: string };

export const text = (t: string): LensReply => ({ content: [{ kind: 'text', text: t }], stopReason: 'end_turn' });
export const toolCall = (toolName: string, input: unknown): LensReply =>
  ({ content: [{ kind: 'tool_use', toolUseId: 'toolu_1', toolName, input }], stopReason: 'tool_use' });
export const overloaded = (anthropicStatus?: number): LensReply => ({
  ok: false,
  error: { type: 'vendor-error', message: 'Overloaded', vendorErrorCode: 'overloaded_error', retryable: true },
  ...(anthropicStatus ? { vendorMetadata: { anthropicStatus } } : {}),
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeLens {
  readonly requests: any[] = [];
  readonly events: any[] = [];
  readonly headers: Array<Record<string, string>> = [];
  readonly reads: string[] = [];
  rejectEvents = false;
  private replies: LensReply[] = [];
  private calls = 0;

  reply(...replies: LensReply[]): this { this.replies.push(...replies); return this; }

  private fetch = async (url: string, init: { method: string; body?: string; headers: Record<string, string> }): Promise<Response> => {
    this.headers.push(init.headers);
    if (init.method === 'GET') { this.reads.push(url); return json(200, { surfaces: [] }); }
    const body = JSON.parse(init.body ?? '{}');
    if (url.endsWith('/holonograph/messages')) return this.messages(body);
    if (url.endsWith('/lens/events')) {
      if (this.rejectEvents) return json(503, { code: 'unavailable', error: 'event store down' });
      const event = types.EvaluationEventSchema.safeParse(body);
      if (!event.success) return json(400, { code: 'invalid_event', error: event.error.message });
      this.events.push(event.data);
      return json(200, { eventId: event.data.eventId });
    }
    return json(404, { code: 'not_found', error: url });
  };

  private messages(body: any): Response {
    const req = types.HolonographMessageRequestSchema.safeParse(body);
    if (!req.success) return json(400, { code: 'invalid_request', error: req.error.message });
    const lightSourceId = body.lightSourceIdOverride ?? this.routedLight(body.surfaceId);
    if (!lightSourceId) return json(404, { code: 'NO_ROUTING', error: `no routing for ${body.surfaceId}` });
    this.requests.push(body);

    const reply: LensReply = this.replies.shift() ?? text('ok');
    if ('network' in reply) throw new Error(reply.network);
    if ('http' in reply) return json(reply.http, { code: reply.code ?? 'lens_error', error: reply.error ?? `lens ${reply.http}` });
    const result = types.LightSourceResultSchema.parse('ok' in reply
      ? { latencyMs: 5, ...reply }
      : {
          ok: true, rawResponse: {}, latencyMs: 5, content: reply.content, stopReason: reply.stopReason,
          tokens: reply.tokens ?? { input: 10, output: 4 }, servedModel: reply.servedModel ?? 'served-model-1', keyId: reply.keyId ?? 'work',
        });
    const callId = `call-${++this.calls}`;
    const record = types.GatewayCallRecordSchema.parse({
      callId, correlationId: body.correlationId, occurredAt: '2026-12-04T00:00:00.000Z', surfaceId: body.surfaceId,
      lightSourceId, runMode: this.headers.at(-1)?.['x-holonograph-run-mode'] ?? 'production', ok: result.ok !== false,
      light: {
        rawResponse: result, servedModel: (result as any).servedModel, latencyMs: 5,
        ...(result.ok === false ? { error: (result as any).error } : {}),
      },
      injection: { skillsApplied: [], lessonsApplied: [], composedTextLength: 0, cacheHintApplied: false },
      effectiveInjectionRequest: {},
    });
    return json(200, { callId, correlationId: body.correlationId, surfaceId: body.surfaceId, lightSourceId, result, record });
  }

  private routedLight(surfaceId: string): string | undefined {
    const r = pmContract().routings.find((x) => x.surfaceId === surfaceId && (!x.activeRunModes || x.activeRunModes.includes('production')));
    return Array.isArray(r?.lightSourceId) ? r?.lightSourceId[0] : r?.lightSourceId;
  }

  readonly Client = ((fetchImpl) => class extends HolonographClient {
    constructor(options: any) { super({ ...options, fetch: fetchImpl } as any); }
  })(this.fetch as unknown as typeof fetch);

  readonly module = { HolonographClient: this.Client };
}

export type FakeDeps = LensCallDeps & { enqueueJudge: ReturnType<typeof vi.fn>; storeRaw: ReturnType<typeof vi.fn> };

export function lensDeps(lens: FakeLens, over: Partial<LensCallDeps> = {}): FakeDeps {
  return {
    loadClient: async () => lens.module,
    activeLensVersion: async () => 'lens-v-1',
    loadTypes: async () => types,
    plan: planJudges,
    enqueueJudge: vi.fn(async () => undefined),
    storeRaw: vi.fn(async () => undefined),
    ...over,
  } as FakeDeps;
}

export const dimensionOf = (event: any, id: string) => event.surface.dimensions.find((d: any) => d.dimensionId === id);
