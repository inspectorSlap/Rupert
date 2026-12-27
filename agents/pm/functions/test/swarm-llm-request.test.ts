import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_CONFIG } from '../src/firestore/config';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const lens = vi.hoisted(() => ({ deps: null as any }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/platform/lens-call', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surfaceId: any, req: any) => actual.lensCall(surfaceId, req, lens.deps) };
});
vi.mock('../src/firestore/admin', () => ({
  get db() { return fs.current.db; },
  get admin() { return fs.current.admin; },
}));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: vi.fn(async () => {}) }));

import { FakeLens, lensDeps, overloaded, text, toolCall } from './helpers/fake-lens';
import { fakeFirestore } from './helpers/fake-firestore';
import { LensStageError, LensVendorError } from '../src/platform/lens-call';
import { anthropicModelToCanonical, canonicalToAnthropicModel, probeAndRecoverSwarmChannel, stripThinkingBlocks, swarmLLM, SwarmLLMClientError } from '../src/platform/swarm-llm';
import { checkSwarmLens } from '../src/platform/health';
import { withContext } from '../src/platform/context';
import { sendSystemAlert } from '../src/gchat/notify';

describe('anthropicModelToCanonical — light-source id form {vendor}/{model_family}/{version}', () => {
  it('canonicalizes a SINGLE-component version (the dark-surface regression)', () => {
    expect(anthropicModelToCanonical('claude-sonnet-5')).toBe('anthropic/claude-sonnet/5');
    expect(anthropicModelToCanonical('claude-opus-5')).toBe('anthropic/claude-opus/5');
  });
  it('still canonicalizes hyphenated versions', () => {
    expect(anthropicModelToCanonical('claude-sonnet-5-5')).toBe('anthropic/claude-sonnet/5-5');
    expect(anthropicModelToCanonical('claude-opus-4-6')).toBe('anthropic/claude-opus/4-6');
    expect(anthropicModelToCanonical('claude-sonnet-4-5')).toBe('anthropic/claude-sonnet/4-5');
  });
  it('still strips the date snapshot suffix', () => {
    expect(anthropicModelToCanonical('claude-haiku-4-5-20251001')).toBe('anthropic/claude-haiku/4-5');
  });
  it('passes through an already-canonical or unknown id unchanged', () => {
    expect(anthropicModelToCanonical('anthropic/claude-sonnet/5')).toBe('anthropic/claude-sonnet/5');
    expect(anthropicModelToCanonical('gpt-4o')).toBe('gpt-4o');
  });
});

describe('every configured model canonicalizes to a valid lens lightSourceId', () => {
  const CANONICAL = /^anthropic\/claude-(opus|sonnet|haiku)\/[0-9]+(?:-[0-9]+)*$/;
  const models: Record<string, string> = {
    classificationModel: DEFAULT_CONFIG.classificationModel,
    chatModel:           DEFAULT_CONFIG.chatModel,
    draftModel:          DEFAULT_CONFIG.draftModel,
  };
  for (const [field, model] of Object.entries(models)) {
    it(`${field} ("${model}") → {vendor}/{model_family}/{version}`, () => {
      expect(anthropicModelToCanonical(model)).toMatch(CANONICAL);
    });
  }
});

describe('stripThinkingBlocks — PM callers must see the decision at content[0] (thinking regression)', () => {
  const text = { type: 'text', text: '{"action":"create"}' } as any;
  const think = { type: 'thinking', thinking: 'let me reason...' } as any;
  const redacted = { type: 'redacted_thinking', data: 'xxx' } as any;
  const toolUse = { type: 'tool_use', name: 'report', input: { action: 'create' } } as any;

  it('drops a leading thinking block so content[0] is the text decision (the ticket-drop bug)', () => {
    const out = stripThinkingBlocks([think, text]);
    expect(out).toEqual([text]);
    expect(out[0].type).toBe('text');
  });
  it('drops redacted_thinking too, and keeps tool_use (forced-tool surfaces)', () => {
    expect(stripThinkingBlocks([redacted, toolUse])).toEqual([toolUse]);
  });
  it('leaves a clean response (no thinking) untouched', () => {
    expect(stripThinkingBlocks([text])).toEqual([text]);
    expect(stripThinkingBlocks([toolUse])).toEqual([toolUse]);
  });
  it('keeps the original if filtering would empty it (degenerate thinking-only response)', () => {
    expect(stripThinkingBlocks([think])).toEqual([think]);
  });
  it('never throws on a non-array', () => {
    expect(stripThinkingBlocks(undefined as any)).toBeUndefined();
  });
});

const base = { intent: 'spam-filter', system: 'system prompt', user: 'user prompt' };

let fake: FakeLens;
beforeEach(() => {
  vi.clearAllMocks();
  process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
  fs.current = fakeFirestore();
});
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; vi.unstubAllGlobals(); });

describe('swarmLLM dispatch', () => {
  it('resolves the surface from the intent, and sends the SDK model\'s thinking rule', async () => {
    await swarmLLM({ ...base, model: 'anthropic/claude-haiku/5-5', maxTokens: 256 });
    expect(fake.requests[0]).toMatchObject({ surfaceId: 'pm.spam-filter-v1', systemOverride: 'system prompt', maxOutputTokens: 256, vendorOptions: { thinking: { type: 'disabled' } } });
    expect(fake.requests[0]).not.toHaveProperty('temperature');
    expect(fake.events[0].substrate).toMatchObject({ runMode: 'production' });
    expect(fake.events[0].substrate.columns).toMatchObject({ 'light_source.model': 'anthropic/claude-haiku/5-5', 'swarm.intent': 'spam-filter' });
  });

  it('falls back to the default model with none named', async () => {
    await swarmLLM(base);
    expect(fake.events[0].substrate.columns['light_source.model']).toBe('anthropic/claude-haiku/5-5');
  });

  it('propagates runMode and correlationId from the active context', async () => {
    await withContext({ runMode: 'eval', correlationId: 'gmail-1', entryPoint: 't', startedAt: '' }, () => swarmLLM(base));
    expect(fake.requests[0].correlationId).toBe('gmail-1');
    expect(fake.events[0].substrate).toMatchObject({ runMode: 'eval', correlationId: 'gmail-1' });
  });

  it('gives every call the 60s budget unless it asks for its own', async () => {
    const seen: number[] = [];
    const real = fake.Client;
    lens.deps = lensDeps(fake, { loadClient: async () => ({ HolonographClient: class extends real { constructor(o: any) { seen.push(o.dispatchTimeoutMs); super(o); } } }) });
    await swarmLLM(base);
    await swarmLLM({ ...base, timeoutMs: 270_000 });
    expect(seen).toEqual([60_000, 270_000]);
  });

  it('pins the model and its key only when asked', async () => {
    await swarmLLM({ intent: 'gchat', system: 's', user: 'u', model: 'anthropic/claude-sonnet/5', pinModel: true });
    await swarmLLM({ intent: 'gchat', system: 's', user: 'u', model: 'anthropic/claude-sonnet/5' });
    expect(fake.requests[0].lightSourceIdOverride).toBe('anthropic/claude-sonnet/5/work');
    expect(fake.requests[1]).not.toHaveProperty('lightSourceIdOverride');
  });

  it('passes tools and a multi-turn history through', async () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    const tools = [{ name: 't', description: 'x', input_schema: { type: 'object' as const, properties: {} } }];
    await swarmLLM({ intent: 'gchat', system: 's', messages, tools, toolChoice: { type: 'any' }, model: 'anthropic/claude-sonnet/5' });
    expect(fake.requests[0]).toMatchObject({ surfaceId: 'pm.gchat-chat-v1', tools: [{ name: 't' }], toolChoice: { type: 'any' }, messages: [{ role: 'user', content: [{ kind: 'text', text: 'hi' }] }] });
  });

  it('rejects a call PM got wrong, before any lens call', async () => {
    await expect(swarmLLM({ intent: 'nope', system: 's', user: 'u' })).rejects.toBeInstanceOf(SwarmLLMClientError);
    await expect(swarmLLM({ ...base, system: '' })).rejects.toThrow('system required');
    await expect(swarmLLM({ intent: 'gchat', system: 's' })).rejects.toThrow('one of (user, messages)');
    await expect(swarmLLM({ ...base, messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow('mutually exclusive');
    expect(fake.requests).toEqual([]);
  });

  it('keeps the response shape PM\'s call sites read', async () => {
    fake.reply({ ...toolCall('report', { a: 1 }), servedModel: 'm', tokens: { input: 3, output: 2 } });
    const r = await swarmLLM(base);
    expect(r.content[0]).toEqual({ type: 'tool_use', id: 'toolu_1', name: 'report', input: { a: 1 } });
    expect(r).toMatchObject({ stop_reason: 'tool_use', model: 'm', surfaceId: 'pm.spam-filter-v1', usage: { input_tokens: 3, output_tokens: 2 }, eventId: fake.events[0].eventId });
    expect(r.swarm_mediation_latency_ms).toBeGreaterThanOrEqual(0);
  });

  it('warns, and still answers, when a forced tool comes back missing', async () => {
    const { warn } = await import('firebase-functions/logger');
    fake.reply(text('prose'));
    const r = await swarmLLM({ ...base, tools: [{ name: 'report', description: 'd', input_schema: { type: 'object', properties: {} } }], toolChoice: { type: 'tool', name: 'report' } });
    expect(r.content[0].type).toBe('text');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('forced tool_choice returned no tool_use'), expect.objectContaining({ tool: 'report' }));
  });
});

describe('when the lens is down', () => {
  const ALERT_DOC = 'swarm-fallback';
  const alertState = () => fs.current.doc('systemAlerts', ALERT_DOC);
  const fail = () => { fake.reply({ network: 'lens unreachable' }); return swarmLLM(base).catch((e) => e); };
  const pass = async () => { fake.reply(text('ok')); await swarmLLM(base); };
  const PAGE = "PM LLM call failed — the lens call didn't complete";
  const alertsNamed = (title: string) => vi.mocked(sendSystemAlert).mock.calls.filter(([t]) => t === title);

  afterEach(pass);

  it('rethrows: there is no fallback', async () => {
    const err = await fail();
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('lens unreachable');
    expect(fake.requests).toHaveLength(1);
  });

  it('a call that got no answer is a failed dispatch, not the lens answering (the client reports it as status 0)', async () => {
    const err = await fail();
    expect(err).toBeInstanceOf(LensStageError);
    expect(err.stage).toBe('dispatch');
  });

  it('one failure pages nobody: it is logged, counted, and the component turns yellow (spam-filter page)', async () => {
    await fail();
    expect(sendSystemAlert).not.toHaveBeenCalled();
    expect(alertState()).toMatchObject({ state: 'healthy', consecutiveRed: 1, lastSurface: 'pm.spam-filter-v1' });
    expect(await checkSwarmLens()).toMatchObject({ id: 'swarm_llm_lens', status: 'yellow' });
  });

  it('a success after one failure clears the streak quietly', async () => {
    await fail();
    await pass();
    expect(alertState()).toMatchObject({ state: 'healthy', consecutiveRed: 0 });
    expect(sendSystemAlert).not.toHaveBeenCalled();
    expect((await checkSwarmLens()).status).toBe('green');
  });

  it('the second failure in a row pages once, as critical, naming the surface', async () => {
    await fail();
    await fail();
    expect(alertState()).toMatchObject({ state: 'degraded', consecutiveRed: 2, suppressedCount: 0 });
    const pages = alertsNamed(PAGE);
    expect(pages).toHaveLength(1);
    const [, body, severity] = pages[0];
    expect(body).toContain('pm.spam-filter-v1');
    expect(body).toContain('second lens call in a row');
    expect(severity).toBe('critical');
  });

  it('counts repeats inside the window instead of paging again', async () => {
    await fail();
    await fail();
    await fail();
    await fail();
    expect(alertState().suppressedCount).toBe(2);
    expect(alertsNamed(PAGE)).toHaveLength(1);
  });

  it('announces recovery once, as info, on the next call that gets through', async () => {
    await fail();
    await fail();
    await fail();
    await pass();
    expect(alertState().state).toBe('healthy');
    expect(alertsNamed('PM LLM calls restored')).toHaveLength(1);
    const [, body, severity] = alertsNamed('PM LLM calls restored')[0];
    expect(severity).toBe('info');
    expect(body).toContain('~1 further call');
  });

  it('without a lens the component is Claude', async () => {
    vi.stubEnv('RUPERT_PM_MODEL', 'direct');
    expect(await checkSwarmLens()).toMatchObject({ id: 'claude', status: 'green', detail: 'Claude healthy' });
    vi.unstubAllEnvs();
  });

  it('turns the health component red, and green again: the two share that doc by name', async () => {
    expect((await checkSwarmLens()).status).toBe('green');
    await fail();
    await fail();
    expect(await checkSwarmLens()).toMatchObject({ id: 'swarm_llm_lens', status: 'red' });
    await pass();
    expect((await checkSwarmLens()).status).toBe('green');
  });

  it('the page and the recovery are sent before swarmLLM returns: nothing is left running after the call', async () => {
    let sent = false;
    vi.mocked(sendSystemAlert).mockImplementationOnce(async () => { await new Promise((r) => setTimeout(r, 20)); sent = true; });
    await fail();
    await fail();
    expect(sent).toBe(true);
  });

  it('a vendor error is the vendor\'s, not an outage: thrown as it came, with no page', async () => {
    fake.reply(overloaded(529));
    await expect(swarmLLM(base)).rejects.toBeInstanceOf(LensVendorError);
    expect(sendSystemAlert).not.toHaveBeenCalled();
    expect(alertState()).toBeUndefined();
  });

  it('a call PM got wrong is not an outage either', async () => {
    await swarmLLM({ intent: 'nope', system: 's', user: 'u' }).catch(() => undefined);
    expect(sendSystemAlert).not.toHaveBeenCalled();
  });
});

describe('the recovery probe', () => {
  const doc = () => fs.current.doc('systemAlerts', 'swarm-fallback');
  const degraded = () => fs.current.seed('systemAlerts', 'swarm-fallback', { state: 'degraded', consecutiveRed: 2, suppressedCount: 3 });
  const oneFailure = () => fs.current.seed('systemAlerts', 'swarm-fallback', { state: 'healthy', consecutiveRed: 1 });
  const contract = (ok: boolean) => vi.stubGlobal('fetch', vi.fn(async () => (ok ? new Response('{"versionId":"v"}', { status: 200 }) : new Response('', { status: 503 }))));

  it('does nothing while healthy: no contract read', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    await probeAndRecoverSwarmChannel();
    expect(f).not.toHaveBeenCalled();
  });

  it('recovers on a contract read, spending no tokens', async () => {
    degraded();
    contract(true);
    await probeAndRecoverSwarmChannel();
    expect(doc().state).toBe('healthy');
    expect(sendSystemAlert).toHaveBeenCalledWith('PM LLM calls restored', expect.stringContaining('~3 further'), 'info');
    expect(fake.requests).toEqual([]);
  });

  it('stays degraded while the lens is still down', async () => {
    degraded();
    contract(false);
    await probeAndRecoverSwarmChannel();
    expect(doc().state).toBe('degraded');
    expect(sendSystemAlert).not.toHaveBeenCalled();
  });

  it('after one failed call, a reachable lens clears the streak quietly', async () => {
    oneFailure();
    contract(true);
    await probeAndRecoverSwarmChannel();
    expect(doc()).toMatchObject({ state: 'healthy', consecutiveRed: 0 });
    expect(sendSystemAlert).not.toHaveBeenCalled();
  });

  it('after one failed call, an unreachable lens is the second red, and pages', async () => {
    oneFailure();
    contract(false);
    await probeAndRecoverSwarmChannel();
    expect(doc()).toMatchObject({ state: 'degraded', consecutiveRed: 2 });
    expect(sendSystemAlert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('the recovery probe'), 'critical');
  });

  it('never throws out of the schedule', async () => {
    degraded();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    await expect(probeAndRecoverSwarmChannel()).resolves.toBeUndefined();
  });
});

describe('calling Claude directly', () => {
  const doc = () => fs.current.doc('systemAlerts', 'swarm-fallback');
  const ask = () => swarmLLM({ intent: 'classify', system: 's', user: 'u' });
  beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('RUPERT_PM_MODEL', 'direct'); vi.stubEnv('ANTHROPIC_API_KEY', 'fixture'); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  const settle = async (p: Promise<unknown>) => { const r = p.then(() => 'ok', (e) => e); await vi.runAllTimersAsync(); return r; };

  it('pages when Claude cannot be reached twice, shows it in health, and recovers by itself', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await settle(ask()); await settle(ask());
    expect(doc()).toMatchObject({ state: 'degraded', consecutiveRed: 2 });
    expect(sendSystemAlert).toHaveBeenCalledWith('PM LLM calls failing — Claude unreachable', expect.not.stringMatching(/lens/i), 'critical');
    expect(await checkSwarmLens()).toMatchObject({ status: 'red', detail: expect.stringContaining('Claude unreachable') });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [] })));
    await settle(probeAndRecoverSwarmChannel());
    expect(doc().state).toBe('healthy');
    expect(await checkSwarmLens()).toMatchObject({ status: 'green', detail: 'Claude healthy' });
  });

  it('a refused call carries its status and is not an outage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 })));
    expect(await settle(ask())).toMatchObject({ status: 529, message: expect.stringContaining('Overloaded') });
    expect(doc()).toBeUndefined();
  });
});

describe('canonicalToAnthropicModel', () => {
  it('inverts the canonical form and leaves anything else alone', () => {
    expect(canonicalToAnthropicModel('anthropic/claude-sonnet/5')).toBe('claude-sonnet-5');
    expect(canonicalToAnthropicModel('claude-haiku-5-5')).toBe('claude-haiku-5-5');
  });
});
