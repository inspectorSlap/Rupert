/**
 * A lens on the wire (ported from Otto functions/test/helpers/fake-lens.ts). The REAL @holonograph/client runs against a fake fetch, so a test goes through the
 * client's own result shape and event validation. A fake client object would hide exactly the seam these
 * tests exist for: what the lens answers, and what reaches it.
 */
import { vi } from 'vitest';
import * as client from '@holonograph/client';
import * as types from '@holonograph/types-public';

export const lensTypes = types;
export const lensClient = client;

// The lens's own schema is the oracle for a reply: a hand-written one couldn't catch a client bump that moves a field.
const ok = (content: any[], over: Record<string, unknown> = {}) => (types as any).LightSourceResultSchema.parse({
  ok: true, requestId: 'r1', lightSourceId: 'anthropic/claude-sonnet/5-5', servedModel: 'claude-sonnet-5-5', content,
  stopReason: 'end_turn', tokens: { input: 5, output: 6, cacheRead: 3, cacheWrite: 1 }, costUsd: 0, latencyMs: 1, keyId: 'personal', ...over,
});
export const textReply = (text: string, over: Record<string, unknown> = {}) => ok([{ kind: 'text', text }], over);
export const emptyReply = (over: Record<string, unknown> = {}) => ok([], over);
export const toolReply = (toolName: string, input: unknown, over: Record<string, unknown> = {}) =>
  ok([{ kind: 'tool_use', toolUseId: 'toolu_1', toolName, input }], { stopReason: 'tool_use', ...over });
/** `ok: false`: the lens answered, the provider failed. */
export const notOk = (message = 'upstream failed') => (types as any).LightSourceResultSchema.parse({
  ok: false, requestId: 'r1', lightSourceId: 'anthropic/claude-sonnet/5-5', content: [], tokens: { input: 0, output: 0 }, costUsd: 0, latencyMs: 1,
  error: { type: 'vendor-error', status: 529, message, retryable: true },
});
/** A refusal at HTTP level, like 404 NO_ROUTING or a 503. */
export const httpFailure = (status: number, code: string, error = code) => ({ httpFailure: { status, code, error } });
/** A dead connection. */
export const unreachable = (message = 'ECONNRESET') => ({ unreachable: message });

/** Client 0.29 requires the lens's own record of a dispatch and refuses a reply without one; the lens's schema builds it. */
export const callRecord = (callId: string, body: any, lightSourceId: string, result: any) => (types as any).GatewayCallRecordSchema.parse({
  callId, correlationId: body.correlationId, occurredAt: '2026-12-04T00:00:00.000Z', surfaceId: body.surfaceId,
  lightSourceId, runMode: 'production', ok: result?.ok !== false,
  light: {
    rawResponse: result, servedModel: result?.servedModel, latencyMs: 1,
    ...(result?.ok === false ? { error: { type: result.error.type, message: result.error.message } } : {}),
  },
  injection: { skillsApplied: [], lessonsApplied: [], composedTextLength: 0, cacheHintApplied: false },
  effectiveInjectionRequest: {},
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface FakeLens {
  dispatches: any[];                 // bodies of POST /holonograph/messages
  dispatchHeaders: Array<Record<string, string>>;
  extraReads: string[];              // lens reads other than the one contract version read per client
  events: any[];                     // bodies of POST /lens/events that the lens accepted
  failEvents: (times: number) => void;
  /** Every event from now on is refused as invalid (400): the lens did not store it, and won't on a retry. */
  refuseEvents: () => void;
  failContractRead: () => void;
  /** The sample surface's judged dimension's passThreshold in the published contract. */
  setPassMark: (mark: number | undefined) => void;
  reply: (...replies: any[]) => void;
}

const PUBLISHED_VERSION = 'lv-1';
const publishedContract = (mark: number | undefined) => ({
  agentId: 'rupert-swarm', routings: [],
  surfaces: [{
    id: 'home.sample-v1',
    dimensions: [{ id: 'mediation_completed' }, { id: 'sample_quality', ...(mark === undefined ? {} : { passThreshold: mark }) }],
  }],
});

export function fakeLens(routing: Record<string, string> = {}): FakeLens {
  const replies: any[] = [];
  const lens: FakeLens = {
    dispatches: [], dispatchHeaders: [], extraReads: [], events: [],
    failEvents: (times) => { eventFailures = times; },
    refuseEvents: () => { eventsRefused = true; },
    failContractRead: () => { contractDown = true; },
    setPassMark: (mark) => { passMark = mark; },
    reply: (...r) => { replies.push(...r); },
  };
  let eventFailures = 0;
  let eventsRefused = false;
  let contractDown = false;
  let passMark: number | undefined = 7;

  vi.stubGlobal('fetch', vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/aperture/contract/version') {   // the version read (Holonograph 0.51.5)
      return contractDown ? json({ error: 'down' }, 503) : json({ versionId: PUBLISHED_VERSION });
    }
    if (url.pathname === `/lens/snapshots/${PUBLISHED_VERSION}`) {   // the whole contract (the judge's pass mark)
      return json({ snapshot: { versionId: PUBLISHED_VERSION, surfaceContract: publishedContract(passMark) } });
    }
    if (url.pathname === '/lens/events') {
      if (eventFailures > 0) { eventFailures--; return json({ code: 'server_error', error: 'lens down' }, 503); }
      if (eventsRefused) return json({ code: 'invalid_event', error: 'refused' }, 400);
      const event = JSON.parse(init.body);
      const parsed = (types as any).EvaluationEventSchema.safeParse(event);   // the lens validates what it stores
      if (!parsed.success) return json({ code: 'invalid_event', error: parsed.error.message }, 400);
      lens.events.push(event);
      return json({ eventId: event.eventId });
    }
    if (url.pathname === '/holonograph/messages') {
      const body = JSON.parse(init.body);
      lens.dispatches.push(body);
      lens.dispatchHeaders.push(init.headers);
      const r = replies.shift();
      if (!r) throw new Error(`fake lens: no reply queued for ${body.surfaceId}`);
      if (r.unreachable) throw new Error(r.unreachable);
      if (r.httpFailure) return json({ code: r.httpFailure.code, error: r.httpFailure.error }, r.httpFailure.status);
      const callId = `call-${lens.dispatches.length}`;
      const lightSourceId = routing[body.surfaceId] ?? 'anthropic/claude-sonnet/5-5/personal';
      return json({ callId, correlationId: body.correlationId, surfaceId: body.surfaceId, lightSourceId, result: r, record: callRecord(callId, body, lightSourceId, r) });
    }
    if (url.pathname.startsWith('/holonograph/')) {
      lens.extraReads.push(url.pathname);
      return json({ surfaces: [] });
    }
    return json({});   // anything else (the exchange) is not under test
  }));
  return lens;
}
