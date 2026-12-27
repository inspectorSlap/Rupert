import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';
import * as types from '@holonograph/types-public';

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/logger', () => log);

import { FakeLens, dimensionOf, lensDeps, overloaded, text, toolCall } from './helpers/fake-lens';
import { producerSurfaces, surfaceOf } from './helpers/contract';
import { LensVendorError, PM_KEY, SWARM_TAG_COLUMNS, lensCall, openLensClient, type LensCallDeps } from '../src/platform/lens-call';
import { judgeOn, scoreJudgeJob } from '../src/judges/worker';
import { JUDGE_MODEL_ANTHROPIC } from '../src/judges/quality';
import type { JudgeJob } from '../src/judges/job';
import { INTENT_SURFACE_MAP } from '../src/platform/swarm-intent-guard';
import { canonPromptHash, promptDefiningBody } from '../src/aperture/canon-hash';

const REQ = { intent: 'ticket-comment', system: 'the system', user: 'the input', correlationId: 'c1', runMode: 'production', model: 'claude-haiku-5-5' };
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

let lens: FakeLens;
beforeEach(() => { process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'pm-token'; lens = new FakeLens(); vi.clearAllMocks(); });
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

describe('the identity columns the contract expects', () => {
  const owned = (id: string) => /^(swarm\.|light_source\.|(system|user|prompt)_hash)/.test(id);
  const SURFACES = Object.entries(INTENT_SURFACE_MAP);

  it('every intent lands on a surface the contract declares', () => {
    const declared = producerSurfaces().map((s) => s.id);
    expect(SURFACES.map(([, surface]) => surface).filter((s) => !declared.includes(s))).toEqual([]);
  });

  it.each(SURFACES)('%s stamps every column of its surface that lensCall owns', async (intent, surfaceId) => {
    await lensCall(surfaceId, { ...REQ, intent, pinModel: true }, lensDeps(lens));
    const columns = lens.events[0].substrate.columns;
    const expected = surfaceOf(surfaceId).substrateColumns.map((c) => c.id).filter(owned);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.filter((c) => !columns[c])).toEqual([]);
  });

  it('stamps the values the swarm reads, not just the keys', async () => {
    await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens));
    expect(lens.events[0].substrate.columns).toMatchObject({
      'swarm.origin': 'pm', 'swarm.executor': 'pm', 'swarm.skill_owner': 'pm', 'swarm.exchange_routed': 'false',
      'swarm.intent': 'ticket-comment', 'swarm.key_choice': PM_KEY, 'build.commit': expect.any(String),
      'light_source.model': 'anthropic/claude-haiku/5-5', 'light_source.temperature': 'default',
      system_hash: sha('the system'), user_hash: sha('the input'),
    });
  });

  it('stamps the canon-v1 prompt hash, from the real serializer', async () => {
    await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens));
    const expected = canonPromptHash(promptDefiningBody({ system: 'the system', user: 'the input', maxTokens: 4096 }), types);
    expect(lens.events[0].substrate.columns).toMatchObject({ prompt_hash: expected.hash, prompt_hash_algo: 'canon-v1/sha256' });
  });

  it('hashes a multi-turn history, not an empty input', async () => {
    const messages = [{ role: 'user' as const, content: 'hello' }];
    await lensCall('pm.gchat-chat-v1', { ...REQ, intent: 'gchat', user: undefined, messages, model: 'claude-sonnet-5' }, lensDeps(lens));
    expect(lens.events[0].substrate.columns.user_hash).toBe(sha(JSON.stringify(messages)));
  });

  it('every swarm tag the contract declares reaches the event as a cohort tag', async () => {
    await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens));
    const tags = lens.events[0].surface.cohortTags.map((t: string) => t.split('=')[0]);
    const declared = surfaceOf('pm.ticket-comment-v1').cohortTags.filter((t) => t.startsWith('swarm.') && t !== 'swarm.trigger_kind');
    expect(declared.length).toBeGreaterThanOrEqual(5);
    expect(declared.filter((t) => !tags.includes(t))).toEqual([]);
    expect(tags).toEqual(expect.arrayContaining(SWARM_TAG_COLUMNS));
  });

  it('a failed call\'s event still carries them, or the failure can\'t be sliced', async () => {
    lens.reply(overloaded(529));
    await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens)).catch(() => undefined);
    const columns = lens.events[0].substrate.columns;
    const expected = surfaceOf('pm.ticket-comment-v1').substrateColumns.map((c) => c.id).filter(owned);
    expect(expected.filter((c) => !columns[c])).toEqual([]);
  });

  it('caller columns land beside them, and an unset one stays an empty column the lens accepts', async () => {
    await lensCall('pm.ticket-comment-v1', { ...REQ, substrate: { list: 3, flag: false, unset: undefined, nothing: null } }, lensDeps(lens));
    expect(lens.events[0].substrate.columns).toMatchObject({ list: '3', flag: 'false', unset: '', nothing: '' });
  });

  it('promotes a cohort.* column to a tag', async () => {
    await lensCall('pm.draft-voice-v1', { ...REQ, intent: 'draft-voice', model: 'claude-sonnet-5-5', substrate: { 'cohort.direct': 'true', 'cohort.blank': '  ' } }, lensDeps(lens));
    expect(lens.events[0].surface.cohortTags).toContain('direct=true');
    expect(lens.events[0].surface.cohortTags.filter((t: string) => t.startsWith('blank'))).toEqual([]);
  });

  it('drops a reserved column instead of losing the event to it', async () => {
    const r = await lensCall('pm.ticket-comment-v1', { ...REQ, substrate: { 'judge.kind': 'x', 'lens.y': 'z', kept: 'yes' } }, lensDeps(lens));
    expect(r.eventId).toBe(lens.events[0].eventId);
    expect(lens.events[0].substrate.columns).toMatchObject({ kept: 'yes' });
    expect(lens.events[0].substrate.columns).not.toHaveProperty(['judge.kind']);
    expect(log.error).toHaveBeenCalledWith('lensCall: dropped reserved substrate columns', expect.objectContaining({ dropped: ['judge.kind', 'lens.y'] }));
  });
});

describe('the request on the wire', () => {
  it('authenticates as PM, under the call\'s run mode', async () => {
    await lensCall('pm.ticket-comment-v1', { ...REQ, runMode: 'eval' }, lensDeps(lens));
    expect(lens.headers[0]).toMatchObject({ authorization: 'Bearer pm-token', 'x-holonograph-run-mode': 'eval', 'x-holonograph-correlation-id': 'c1' });
    expect(lens.events[0].substrate.runMode).toBe('eval');
  });

  it('makes no contract or audit read on the call path', async () => {
    await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens));
    expect(lens.reads).toEqual([]);
  });

  it('a tool loop reaches the lens in a shape it accepts', async () => {
    await lensCall('pm.gchat-chat-v1', {
      ...REQ, intent: 'gchat', user: undefined, model: 'claude-sonnet-5', toolChoice: { type: 'auto' },
      tools: [{ name: 'lookup', description: 'd', input_schema: { type: 'object', properties: {} } }],
      messages: [
        { role: 'user', content: 'find it' },
        { role: 'assistant', content: [{ type: 'text', text: 'checking', citations: null }, { type: 'tool_use', id: 't1', name: 'lookup', input: { q: 1 } }] as any },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'found' }] },
      ],
    }, lensDeps(lens));
    expect(lens.requests).toHaveLength(1);
    expect(lens.requests[0].messages.map((m: any) => m.content.map((b: any) => b.kind))).toEqual([['text'], ['text', 'tool_use'], ['tool_result']]);
  });

  it('the thinking option is one the lens passes on', async () => {
    expect(types.ANTHROPIC_VENDOR_OPTIONS_ALLOWLIST.has('thinking')).toBe(true);
    await lensCall('pm.draft-voice-v1', { ...REQ, intent: 'draft-voice', model: 'claude-sonnet-5-5' }, lensDeps(lens));
    expect(lens.requests[0].vendorOptions).toEqual({ thinking: { type: 'between_tools' } });
  });
});

describe('an answer', () => {
  it('comes back with what the lens served, the event id that landed and the raw store written', async () => {
    lens.reply({ ...text('hello'), servedModel: 'claude-haiku-5-5-20261001', keyId: 'work', tokens: { input: 7, output: 3, cacheRead: 2, cacheWrite: 1 } });
    const deps = lensDeps(lens);
    const r = await lensCall('pm.ticket-comment-v1', REQ, deps);
    expect(r).toMatchObject({
      content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', model: 'claude-haiku-5-5-20261001', keyUsed: 'work',
      eventId: lens.events[0].eventId, usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 },
    });
    expect(lens.events[0].substrate.columns.light_source_served_model).toBe('claude-haiku-5-5-20261001');
    expect(deps.storeRaw).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: 'pm.ticket-comment-v1', system: 'the system', user: 'the input', correlationId: 'c1' }));
  });

  it('survives a lens that refuses the event: the model already answered', async () => {
    lens.rejectEvents = true;
    lens.reply(text('hello'));
    const deps = lensDeps(lens);
    const r = await lensCall('pm.ticket-comment-v1', REQ, deps);
    expect(r.content).toEqual([{ type: 'text', text: 'hello' }]);
    expect(r.eventId).toBeUndefined();
    expect(lens.requests).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('reportOutcome failed'), expect.objectContaining({ correlationId: 'c1' }));
  });
});

describe('a failed call', () => {
  it('ok:false throws with the vendor\'s status and leaves a failed event with its reason', async () => {
    lens.reply(overloaded(529));
    const err: any = await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens)).catch((e) => e);
    expect(err).toBeInstanceOf(LensVendorError);
    expect(err.status).toBe(529);
    expect(err.message).toContain('overloaded_error');
    expect(lens.requests).toHaveLength(1);
    expect(dimensionOf(lens.events[0], 'mediation_completed')).toMatchObject({ passed: false, actual: 'vendor_error' });
    expect(lens.events[0].surface.passed).toBe(false);
    expect(lens.events[0].light.error).toMatchObject({ type: 'vendor-error', message: 'Overloaded', vendorErrorCode: 'overloaded_error' });
  });

  it('ok:false without a vendor status still throws, as a 502 that names the vendor error', async () => {
    lens.reply(overloaded());
    const err: any = await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens)).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toContain('overloaded_error');
  });

  it('still throws the vendor error when even the failure trace can\'t land', async () => {
    lens.rejectEvents = true;
    lens.reply(overloaded(529));
    await expect(lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens))).rejects.toBeInstanceOf(LensVendorError);
  });

  it.each([
    ['a 500 from the lens', { http: 500, error: 'boom' }, 'boom'],
    ['a 401 on the token', { http: 401, error: 'bad token' }, 'bad token'],
    ['a dropped connection', { network: 'ECONNRESET' }, 'ECONNRESET'],
  ])('%s throws, is not retried here, and leaves one dispatch-failure event', async (_n, reply, message) => {
    lens.reply(reply as any);
    await expect(lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens))).rejects.toThrow(message);
    expect(lens.requests).toHaveLength(1);
    expect(lens.events).toHaveLength(1);
    expect(lens.events[0].substrate.provenance).toBe('dispatch-failure');
    expect(lens.events[0].surface.cohortTags).toEqual(expect.arrayContaining([types.DISPATCH_FAILURE_COHORT_TAG, expect.stringMatching(/^dispatch\.error=/)]));
  });

  it('a surface with no routing is a 404 NO_ROUTING, not a quiet default', async () => {
    const err: any = await lensCall('pm.not-a-surface-v1', REQ, lensDeps(lens)).catch((e) => e);
    expect(err).toMatchObject({ status: 404, code: 'NO_ROUTING' });
    expect(lens.requests).toEqual([]);
  });

  it('an invalid pin never reaches the model', async () => {
    const err: any = await lensCall('pm.ticket-comment-v1', { ...REQ, model: 'gpt-4o', pinModel: true }, lensDeps(lens)).catch((e) => e);
    expect(err).toMatchObject({ status: 400 });
    expect(lens.requests).toEqual([]);
  });

  it('an empty reply is reported as no_content and returned for the call site to handle', async () => {
    lens.reply({ content: [], stopReason: 'max_tokens' });
    const r = await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens));
    expect(r.content).toEqual([]);
    expect(r.stop_reason).toBe('max_tokens');
    expect(dimensionOf(lens.events[0], 'mediation_completed')).toMatchObject({ passed: false, actual: 'no_content' });
  });
});

describe('a forced tool goes to the lens as asked (the lens adapts it for 5.5, 0.45.1)', () => {
  const tool = { name: 'report', description: 'd', input_schema: { type: 'object' as const, properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a', 'b'] } };
  const FORCED = { ...REQ, model: 'claude-sonnet-5-5', tools: [tool], toolChoice: { type: 'tool' as const, name: 'report' } };
  const good = toolCall('report', { a: '1', b: '2' });

  it('a valid call is one request, with the forced choice and the caller\'s system prompt unchanged', async () => {
    lens.reply(good);
    const r = await lensCall('pm.scheduling-v1', FORCED, lensDeps(lens));
    expect(lens.requests).toHaveLength(1);
    expect(lens.requests[0].toolChoice).toEqual({ type: 'tool', name: 'report' });
    expect(JSON.stringify(lens.requests[0])).not.toContain('Respond ONLY');
    expect(lens.events[0].substrate.columns['light_source.tool_choice_compat']).toBeUndefined();
    expect(r.content[0]).toMatchObject({ type: 'tool_use', input: { a: '1', b: '2' } });
  });

  it('no tool call comes back as it is: the lens has already nudged, nothing is fabricated', async () => {
    lens.reply(text('I would rather explain.'));
    const r = await lensCall('pm.scheduling-v1', FORCED, lensDeps(lens));
    expect(lens.requests).toHaveLength(1);
    expect(r.content).toEqual([{ type: 'text', text: 'I would rather explain.' }]);
  });

  it('a failed call throws', async () => {
    lens.reply(overloaded(529));
    await expect(lensCall('pm.scheduling-v1', FORCED, lensDeps(lens))).rejects.toBeInstanceOf(LensVendorError);
    expect(lens.requests).toHaveLength(1);
  });

  it('every required tool of an `any` choice satisfies it', async () => {
    const other = { ...tool, name: 'other' };
    lens.reply(toolCall('other', { a: '1', b: '2' }));
    await lensCall('pm.gchat-chat-v1', { ...FORCED, intent: 'gchat', tools: [tool, other], toolChoice: { type: 'any' as const } }, lensDeps(lens));
    expect(lens.requests).toHaveLength(1);
    expect(lens.requests[0].toolChoice).toEqual({ type: 'any' });
  });
});

describe('the call site on the event', () => {
  let lens: FakeLens;
  beforeEach(() => { lens = new FakeLens(); });
  const FORCED = {
    ...REQ, model: 'claude-sonnet-5-5',
    tools: [{ name: 'decide', input_schema: { type: 'object' as const, required: ['label'], properties: { label: { type: 'string' } } } }],
    toolChoice: { type: 'tool' as const, name: 'decide' },
  };
  const viaWrapper = async () => await lensCall('pm.ticket-comment-v1', { ...REQ, callSiteDepth: 1 }, lensDeps(lens));

  it.each([
    ['a plain call', async () => { await lensCall('pm.ticket-comment-v1', REQ, lensDeps(lens)); }, () => lens.reply(text('ok'))],
    ['a forced-tool call', async () => { await lensCall('pm.ticket-comment-v1', FORCED, lensDeps(lens)); }, () => lens.reply(toolCall('decide', { label: 'x' }))],
    ['a nudged call', async () => { await lensCall('pm.ticket-comment-v1', FORCED, lensDeps(lens)); }, () => lens.reply(text('no tool'), toolCall('decide', { label: 'x' }))],
    ['a call through a wrapper', async () => { await viaWrapper(); }, () => lens.reply(text('ok'))],
  ])('names the caller of lensCall, not lens-call.ts: %s', async (_, run, replies) => {
    replies();
    await run();
    const event = lens.events.at(-1);
    expect(event.callSiteId).toContain('lens-wire.test.ts');
    expect(event.callSiteProvenance).toBe('observed');
  });
});

describe('two channels through the real client', () => {
  let receiver: http.Server;
  let spans: any[];
  let endpoint: string;
  beforeEach(async () => {
    spans = [];
    receiver = http.createServer((q, s) => {
      let b = '';
      q.on('data', (c) => (b += c));
      q.on('end', () => { spans.push(JSON.parse(b || '{}')); s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); });
    });
    await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', () => r()));
    endpoint = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/v1/traces`;
  });
  afterEach(() => { receiver.close(); });
  const traced = (over: Partial<LensCallDeps> = {}) => lensDeps(lens, { traceHeaders: async () => ({ Authorization: 'Bearer t' }), traceEndpoint: endpoint, ...over });
  const resourceOf = (span: any) => Object.fromEntries((span?.resourceSpans?.[0]?.resource?.attributes ?? []).map((a: any) => [a.key, a.value?.stringValue]));

  it('stores the event on the lens and sends its span, before the call returns', async () => {
    lens.reply(text('hello'));
    const r = await lensCall('pm.ticket-comment-v1', REQ, traced());
    expect(r.eventId).toBeDefined();
    expect(lens.events).toHaveLength(1);
    expect(spans.length).toBeGreaterThan(0);
  });

  it('drops the event id and queues no judge when the lens refuses the event: the answer stands', async () => {
    lens.rejectEvents = true;
    lens.reply(text('{"action":"create"}'));
    const deps = traced();
    const r = await lensCall('pm.classifier-v1', { ...REQ, intent: 'classify', pinModel: true }, deps);
    expect(r.content).toEqual([{ type: 'text', text: '{"action":"create"}' }]);
    expect(r.eventId).toBeUndefined();
    expect(deps.enqueueJudge).not.toHaveBeenCalled();
    expect(spans.length).toBeGreaterThan(0);
  });

  it('a call refused before the lens answers sends its dispatch-failure event on both channels', async () => {
    lens.reply({ http: 500, error: 'boom' });
    await expect(lensCall('pm.ticket-comment-v1', REQ, traced())).rejects.toThrow('boom');
    expect(lens.events).toHaveLength(1);
    expect(lens.events[0].substrate.provenance).toBe('dispatch-failure');
    expect(spans.length).toBeGreaterThan(0);
  });

  it('fails the judge job when the lens refuses the verdict, so the sweep retries it', async () => {
    lens.reply(text('{"action":"create"}'));
    const deps = lensDeps(lens);
    await lensCall('pm.classifier-v1', { ...REQ, intent: 'classify', pinModel: true }, deps);
    const job = { ...JSON.parse(JSON.stringify(deps.enqueueJudge.mock.calls[0][0])), verdictEventId: types.newEventId(), status: 'running', attempts: 1 } as JudgeJob;
    lens.rejectEvents = true;
    lens.reply(toolCall('report_classification_quality', { score: 7, rationale: 'Scored against the rubric anchors.' }));
    const c = await openLensClient(lens.module, { runMode: 'production', correlationId: 'c1', model: JUDGE_MODEL_ANTHROPIC }, async () => 'lens-v-1', async () => ({}), endpoint);
    const judge = judgeOn(c, job);
    const { outcome } = await scoreJudgeJob(job, judge.client, { classification_quality_judged: 7 });
    await expect(judge.report(outcome)).rejects.toThrow('did not store');
  });

  it('names this agent and its project on the span resource, as Cloud Trace requires', async () => {
    lens.reply(text('hello'));
    await lensCall('pm.ticket-comment-v1', REQ, traced());
    expect(resourceOf(spans[0])).toMatchObject({ 'gcp.project_id': 'demo-rupert-pm', 'service.name': 'demo-rupert-pm' });
  });
});
