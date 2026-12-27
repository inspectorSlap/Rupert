import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  channelOf, cohortTagsOf, lensCall, LensVendorError, toAnthropicContent, toCanonicalMessages, toColumns, traceEmit, withoutReserved,
  TRACE_ENDPOINT, TRACE_STREAM, type LensCallDeps,
} from '../src/platform/lens-call';

const REQ = {
  intent: 'ticket-comment', system: 's', user: 'u', correlationId: 'c1', runMode: 'production', model: 'claude-haiku-5-5',
  substrate: { list: 3, 'cohort.direct': 'true', unset: undefined },
};
const NO_JUDGES = { output: '', judges: [], subjectColumns: {} };
const TEXT_RESULT = { ok: true, content: [{ kind: 'text', text: 'hello' }], stopReason: 'end_turn', tokens: { input: 5, output: 2, cacheRead: 1, cacheWrite: 0 }, servedModel: 'claude-haiku-5-5', keyId: 'work' };

function deps(over: { create?: any; reportOutcome?: any; plan?: any; results?: any[] } = {}) {
  const created: any[] = [], reported: any[] = [];
  const reportOutcome = over.reportOutcome ?? (async (o: any) => { reported.push(o); return `evt-${reported.length}`; });
  const results = [...(over.results ?? [])];
  const create = over.create ?? (async (r: any) => {
    created.push(r);
    return { reportOutcome, result: { result: results.shift() ?? TEXT_RESULT } };
  });
  class HolonographClient { messages = { create }; }
  return {
    created, reported,
    loadClient: async () => ({ HolonographClient }),
    activeLensVersion: async () => 'lens-v-1',
    loadTypes: async () => ({}),
    plan: over.plan ?? (async () => NO_JUDGES),
    enqueueJudge: vi.fn(async () => undefined),
    storeRaw: vi.fn(async () => undefined),
  } satisfies LensCallDeps & Record<string, unknown>;
}

beforeEach(() => { process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok'; });
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

describe('lensCall', () => {
  it('routes by surface with no model override, and returns Anthropic-shaped content', async () => {
    const d = deps();
    const r = await lensCall('pm.ticket-comment-v1', REQ, d);
    expect(d.created[0]).toMatchObject({ surfaceId: 'pm.ticket-comment-v1', systemOverride: 's', correlationId: 'c1', vendorOptions: { thinking: { type: 'disabled' } }, maxOutputTokens: 4096 });
    expect(d.created[0].lightSourceIdOverride).toBeUndefined();
    expect(r.content).toEqual([{ type: 'text', text: 'hello' }]);
    expect(r).toMatchObject({ eventId: 'evt-1', model: 'claude-haiku-5-5', stop_reason: 'end_turn', keyUsed: 'work' });
    expect(r.usage).toMatchObject({ input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1 });
  });

  it('pins the model and the work key when the call chooses its own', async () => {
    const d = deps();
    await lensCall('pm.classifier-v1', { ...REQ, model: 'claude-sonnet-5', pinModel: true }, d);
    expect(d.created[0].lightSourceIdOverride).toBe('anthropic/claude-sonnet/5/work');
    expect(d.created[0].vendorOptions).toEqual({ thinking: { type: 'disabled' } });
  });

  it('turns thinking off the way Sonnet 5.5 accepts', async () => {
    const d = deps();
    await lensCall('pm.draft-voice-v1', { ...REQ, model: 'claude-sonnet-5-5' }, d);
    expect(d.created[0].vendorOptions).toEqual({ thinking: { type: 'between_tools' } });
    expect(d.created[0].maxOutputTokens).toBe(4096);
  });

  it('honours the caller\'s run mode', async () => {
    const seen: string[] = [];
    await lensCall('s.x', { ...REQ, runMode: 'eval' }, { ...deps(), activeLensVersion: async (_t, m) => { seen.push(m); return 'v'; } });
    expect(seen).toEqual(['eval']);
  });

  it('sends string columns, the swarm identity, and cohort.* as tags', async () => {
    const d = deps();
    await lensCall('pm.ticket-comment-v1', REQ, d);
    const o = d.reported[0];
    expect(o.dimensions).toEqual([{ dimensionId: 'mediation_completed', passed: true, expected: 'completed', actual: 'completed' }]);
    expect(o.substrateColumns).toMatchObject({
      list: '3', unset: '', 'cohort.direct': 'true', 'swarm.origin': 'pm', 'swarm.executor': 'pm', 'swarm.exchange_routed': 'false',
      'swarm.skill_owner': 'pm', 'swarm.key_choice': 'work', 'swarm.intent': 'ticket-comment',
      'light_source.model': 'anthropic/claude-haiku/5-5', 'light_source.temperature': 'default',
    });
    expect(o.substrateColumns.system_hash).toHaveLength(64);
    expect(o.substrateColumns.user_hash).toHaveLength(64);
    expect(o.cohortTags).toContain('direct=true');
    expect(o.cohortTags).toContain('swarm.intent=ticket-comment');
  });

  it('stores the request for the raw-request surfaces, and a failed store costs nothing', async () => {
    const d = deps();
    d.storeRaw.mockRejectedValueOnce(new Error('firestore'));
    await lensCall('pm.classifier-v1', REQ, d);
    expect(d.storeRaw).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: 'pm.classifier-v1', correlationId: 'c1', system: 's', user: 'u' }));
  });
});

describe('lensCall on two channels: the lens, and Cloud Trace', () => {
  const HEADERS = { Authorization: 'Bearer t', 'x-goog-user-project': 'demo-rupert-pm' };
  function traced(over: { create?: any; traceHeaders?: any; plan?: any } = {}) {
    const order: string[] = [];
    const built: any[] = [];
    const shutdown = vi.fn(async () => { order.push('shutdown'); });
    const create = over.create ?? (async () => ({
      reportOutcome: async () => { order.push('report'); return 'evt-1'; },
      result: { result: TEXT_RESULT },
    }));
    class HolonographClient { messages = { create }; shutdown = shutdown; constructor(o: any) { built.push(o); } }
    const enqueueJudge = vi.fn(async () => { order.push('judge'); });
    const d: LensCallDeps = {
      loadClient: async () => ({ HolonographClient }), activeLensVersion: async () => 'lens-v-1', loadTypes: async () => ({}),
      plan: over.plan ?? (async () => NO_JUDGES), enqueueJudge, storeRaw: vi.fn(async () => undefined),
      traceHeaders: over.traceHeaders ?? (async () => HEADERS),
    };
    return { d, built, shutdown, order };
  }

  it('emits dual, serverless, on one stable stream, to Cloud Trace with the resource Google requires', async () => {
    const t = traced();
    await lensCall('pm.ticket-comment-v1', REQ, t.d);
    expect(t.built[0].emit).toMatchObject({
      mode: 'dual', deployment: 'serverless', streamId: TRACE_STREAM,
      otlp: { endpoint: TRACE_ENDPOINT, headers: HEADERS, resourceAttributes: { 'gcp.project_id': 'demo-rupert-pm', 'service.name': 'demo-rupert-pm' } },
    });
    expect(traceEmit(HEADERS).streamId).toBe('pm-lenscall');
  });

  it('flushes both channels once, after the event and before any judge is queued', async () => {
    const plan = async () => ({ ...NO_JUDGES, judges: [{ judgeSurfaceId: 'pm.ticket-comment.quality-v1', dimensionIds: ['d'] }] });
    const t = traced({ plan });
    await lensCall('pm.ticket-comment-v1', REQ, t.d);
    expect(t.order).toEqual(['report', 'shutdown', 'judge']);
  });

  it('flushes when the lens reports a failed call, when the call throws, and when planning throws', async () => {
    const failed = traced({ create: async () => ({ reportOutcome: async () => 'evt-f', result: { result: { ok: false, error: { code: 'x' } } } }) });
    await expect(lensCall('s', REQ, failed.d)).rejects.toBeInstanceOf(LensVendorError);
    expect(failed.shutdown).toHaveBeenCalledTimes(1);
    const thrown = traced({ create: async () => { throw Object.assign(new Error('503'), { status: 503 }); } });
    await expect(lensCall('s', REQ, thrown.d)).rejects.toThrow('503');
    expect(thrown.shutdown).toHaveBeenCalledTimes(1);
    const planless = traced({ plan: async () => { throw new Error('plan broke'); } });
    await expect(lensCall('s', REQ, planless.d)).rejects.toThrow('plan broke');
    expect(planless.shutdown).toHaveBeenCalledTimes(1);
  });

  it("tells the channels' errors apart, as the real client reports them", () => {
    expect(channelOf([new Error('OTLPExporterError: Bad Request')])).toBe('trace');
    expect(channelOf(Object.assign(new Error('schema'), { name: 'HolonographHttpError' }))).toBe('lens');
    expect(channelOf(Object.assign(new Error('sampled'), { name: 'EventNotStoredError' }))).toBe('lens');
  });

  it('no Cloud Trace auth costs the span, never the call: the event goes to the lens only', async () => {
    const t = traced({ traceHeaders: async () => { throw new Error('metadata server down'); } });
    const r = await lensCall('s', REQ, t.d);
    expect(r.eventId).toBe('evt-1');
    expect(t.built[0].emit).toBeUndefined();
  });
});

describe('no caller-side fallback', () => {
  it('throws with no token, and never reaches the lens', async () => {
    delete process.env['HOLONOGRAPH_AGENT_TOKEN'];
    const d = deps();
    await expect(lensCall('s.x', REQ, d)).rejects.toThrow('HOLONOGRAPH_AGENT_TOKEN');
    expect(d.created).toEqual([]);
  });

  it('throws when the lens call fails', async () => {
    await expect(lensCall('s.x', REQ, deps({ create: async () => { throw new Error('502'); } }))).rejects.toThrow('502');
  });

  it('throws when the contract can\'t be read', async () => {
    await expect(lensCall('s.x', REQ, { ...deps(), activeLensVersion: async () => { throw new Error('contract'); } })).rejects.toThrow('contract');
  });

  it('a vendor error throws with Anthropic\'s status, after leaving its trace', async () => {
    const d = deps({ results: [{ ok: false, error: { type: 'vendor-error', message: 'Overloaded', vendorErrorCode: 'overloaded_error' }, vendorMetadata: { anthropicStatus: 529 } }] });
    const err: any = await lensCall('s.x', REQ, d).catch((e) => e);
    expect(err).toBeInstanceOf(LensVendorError);
    expect(err.status).toBe(529);
    expect(err.message).toMatch(/overloaded_error/);
    expect(d.reported[0].dimensions).toEqual([{ dimensionId: 'mediation_completed', passed: false, expected: 'completed', actual: 'vendor_error' }]);
    expect(d.enqueueJudge).not.toHaveBeenCalled();
  });

  it('keeps the answer and never calls again when only reportOutcome fails', async () => {
    const d = deps({ reportOutcome: async () => { throw new Error('emit'); } });
    const r = await lensCall('s.x', REQ, d);
    expect(r.content[0].type).toBe('text');
    expect(r.eventId).toBeUndefined();
    expect(d.created).toHaveLength(1);
    expect(d.enqueueJudge).not.toHaveBeenCalled();
  });

  it('reports no_content on an empty reply, and owes nothing', async () => {
    const plan = vi.fn(async () => NO_JUDGES);
    const d = deps({ plan, results: [{ content: [], tokens: { input: 1, output: 0 } }] });
    const r = await lensCall('s.x', REQ, d);
    expect(r.content).toEqual([]);
    expect(d.reported[0].dimensions[0]).toMatchObject({ passed: false, actual: 'no_content' });
    expect(plan).not.toHaveBeenCalled();
  });
});

describe('judging', () => {
  const judge = { kind: 'chat' as const, judgeSurfaceId: 'pm.gchat-chat.quality-v1', dimensionIds: ['chat_quality_judged'], rubric: 'R' };
  const owing = async () => ({ output: 'hello', judges: [judge], subjectColumns: { is_terminal_turn: 'true' } });

  it('tags what is pending on the subject and queues the job against its event', async () => {
    const d = deps({ plan: owing });
    await lensCall('pm.gchat-chat-v1', { ...REQ, substrate: { 'grounding.x': 'y' } }, d);
    expect(d.reported[0].cohortTags).toContain('judge.pending=chat_quality_judged');
    expect(d.reported[0].substrateColumns.is_terminal_turn).toBe('true');
    expect(d.enqueueJudge).toHaveBeenCalledWith(expect.objectContaining({
      judgeSurfaceId: 'pm.gchat-chat.quality-v1', subjectEventId: 'evt-1', subjectSurfaceId: 'pm.gchat-chat-v1', correlationId: 'c1', runMode: 'production',
      surfaceSystem: 's', surfaceInput: 'u', output: 'hello', groundingFacts: expect.stringContaining('x: y'),
    }));
  });

  it('a job that can\'t be queued never costs the answer', async () => {
    const d = deps({ plan: owing });
    d.enqueueJudge.mockRejectedValueOnce(new Error('firestore'));
    await expect(lensCall('pm.gchat-chat-v1', REQ, d)).resolves.toMatchObject({ eventId: 'evt-1' });
  });

  it('queues nothing when the subject event didn\'t land: there is nothing to link to', async () => {
    const d = deps({ plan: owing, reportOutcome: async () => { throw new Error('emit'); } });
    await lensCall('pm.gchat-chat-v1', REQ, d);
    expect(d.enqueueJudge).not.toHaveBeenCalled();
  });
});

describe('forced tool compat', () => {
  const tool = { name: 'report', description: 'd', input_schema: { type: 'object' as const, properties: { a: { type: 'string' } }, required: ['a'] } };
  const forced = { ...REQ, model: 'claude-sonnet-5-5', tools: [tool], toolChoice: { type: 'tool' as const, name: 'report' } };
  const called = (input: unknown) => ({ ok: true, content: [{ kind: 'tool_use', toolUseId: 't', toolName: 'report', input }], stopReason: 'tool_use', tokens: { input: 1, output: 1 } });

  it('leaves a model that accepts forced choice alone', async () => {
    const d = deps();
    await lensCall('s.x', { ...forced, model: 'claude-haiku-5-5' }, d);
    expect(d.created[0].toolChoice).toEqual({ type: 'tool', name: 'report' });
    expect(d.created[0].systemOverride).toBe('s');
  });

  it('sends Sonnet 5.5 the forced choice as asked (the lens adapts it), keeps the caller\'s hash, and stops at a valid call', async () => {
    const d = deps({ results: [called({ a: 'x' })] });
    await lensCall('s.x', forced, d);
    expect(d.created).toHaveLength(1);
    expect(d.created[0].toolChoice).toEqual({ type: 'tool', name: 'report' });
    expect(d.created[0].systemOverride).toBe('s');
    expect(d.reported[0].substrateColumns['light_source.tool_choice_compat']).toBeUndefined();

    const plain = deps();
    await lensCall('s.x', { ...forced, model: 'claude-haiku-5-5' }, plain);
    expect(d.reported[0].substrateColumns.system_hash).toBe(plain.reported[0].substrateColumns.system_hash);
  });

  it('a forced call is one call and one judged event, whatever its input: strict tools get schema-valid input (no repair turn)', async () => {
    const plan = vi.fn(async () => ({ output: 'o', judges: [{ kind: 'chat' as const, judgeSurfaceId: 'j', dimensionIds: ['d'] }], subjectColumns: {} }));
    const d = deps({ plan, results: [called({})] });
    const r = await lensCall('s.x', forced, d);
    expect(d.created).toHaveLength(1);
    expect(d.enqueueJudge).toHaveBeenCalledTimes(1);
    expect(r.content[0]).toMatchObject({ type: 'tool_use', input: {} });
  });
});

describe('helpers', () => {
  it('toColumns keeps an unset value as an empty column', () => {
    expect(toColumns({ a: 1, b: false, c: null, d: undefined })).toEqual({ a: '1', b: 'false', c: '', d: '' });
  });

  it('cohortTagsOf only takes non-empty cohort.*', () => {
    expect(cohortTagsOf({ 'cohort.x': '1', 'cohort.y': ' ', z: '2' })).toEqual(['x=1']);
  });

  it('withoutReserved drops what reportOutcome would throw on', () => {
    const reserved = (id: string) => id.startsWith('judge.');
    expect(withoutReserved({ 'judge.kind': 'x', ok: 'y' }, reserved, 's')).toEqual({ ok: 'y' });
    expect(withoutReserved({ 'judge.kind': 'x' }, undefined, 's')).toEqual({ 'judge.kind': 'x' });
  });

  it('toCanonicalMessages maps an agentic loop onto the lens blocks', () => {
    const m = toCanonicalMessages({
      messages: [
        { role: 'user', content: 'q' },
        { role: 'assistant', content: [{ type: 'text', text: 'checking', citations: null }, { type: 'tool_use', id: 't1', name: 'lookup', input: { a: 1 } }] as any },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'r', is_error: true }] },
      ],
    });
    expect(m).toEqual([
      { role: 'user', content: [{ kind: 'text', text: 'q' }] },
      { role: 'assistant', content: [{ kind: 'text', text: 'checking' }, { kind: 'tool_use', toolUseId: 't1', toolName: 'lookup', input: { a: 1 } }] },
      { role: 'user', content: [{ kind: 'tool_result', toolUseId: 't1', output: 'r', isError: true }] },
    ]);
    expect(toCanonicalMessages({ user: 'u' })).toEqual([{ role: 'user', content: [{ kind: 'text', text: 'u' }] }]);
  });

  it('toAnthropicContent keeps the order PM\'s parsers read', () => {
    expect(toAnthropicContent([{ kind: 'text', text: 'a' }, { kind: 'tool_use', toolUseId: 'i', toolName: 'n', input: {} }])).toEqual([
      { type: 'text', text: 'a' }, { type: 'tool_use', id: 'i', name: 'n', input: {} },
    ]);
  });
});
