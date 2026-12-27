/** lensCall: Otto's one LLM egress. Lens token only, images on the wire but never in a text record, no fallback. */
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  lensCall, openLensClient, toCanonicalMessages, toolResult, anthropicModelToCanonical, traceEmit, channelOf, TRACE_ENDPOINT, TRACE_STREAM,
  type LensCallDeps, type LensMessage, type LensRequest,
} from '../src/swarm/lens-call';
import { planJudges } from '../src/judges/plan';
import { RUBRIC as OTTO_SKIN_RUBRIC } from '../src/judges/rubrics/otto.skin-compose.quality-v1';
import { mediatedJudge } from '../src/judges/worker';
import { fakeLens, lensClient, lensTypes, toolReply } from './helpers/fake-lens';

const IMAGE_B64 = Buffer.from('a very small synthetic image').toString('base64');
const IMAGE_SHA = createHash('sha256').update(Buffer.from(IMAGE_B64, 'base64')).digest('hex');
const MESSAGES: LensMessage[] = [{
  role: 'user',
  content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: IMAGE_B64 } },
    { type: 'text', text: 'Build an Otto skin from this image.' },
  ],
}];
const TOOL = { name: 'compose_skin', input_schema: { type: 'object', required: ['safe', 'name'] } };
const REQ: LensRequest = {
  intent: 'otto-skin', model: 'claude-sonnet-5-5', maxTokens: 1024, system: 'SYS', messages: MESSAGES,
  tools: [TOOL], toolChoice: { type: 'tool', name: 'compose_skin' }, substrate: { 'cohort.agent': 'otto' }, correlationId: 'otto-skin-1',
};
const VALID = { ok: true, content: [{ kind: 'tool_use', toolUseId: 't', toolName: 'compose_skin', input: { safe: true, name: 'Meta Knight' } }], servedModel: 'claude-sonnet-5-5', keyId: 'personal', stopReason: 'tool_use', tokens: { input: 5, output: 6 } };

function harness(results: any[], reportOutcome: any = vi.fn(async () => 'evt-1')) {
  const queue = [...results];
  const create = vi.fn(async (_: any) => ({ result: { result: queue.shift() }, reportOutcome }));
  const opts: any[] = [];
  class HolonographClient { messages = { create }; constructor(o: any) { opts.push(o); } }
  const deps: LensCallDeps = {
    loadClient: async () => ({ HolonographClient }),
    activeLensVersion: async () => 'lv-1',
    loadTypes: async () => ({ canonicalSerializeV1: (v: unknown) => JSON.stringify(v), CANON_V1_ALGO: 'canon-v1/sha256' }),
    plan: planJudges,
    enqueueJudge: vi.fn(async () => {}),
  };
  return { create, opts, deps, reportOutcome };
}

beforeEach(() => { process.env.HOLONOGRAPH_AGENT_TOKEN = 'lens-token'; delete process.env.SWARM_JUDGE_DISABLED; });
afterEach(() => { delete process.env.HOLONOGRAPH_AGENT_TOKEN; });

describe('the call', () => {
  it('goes to the surface under the lens token, naming no key of its own', async () => {
    const h = harness([VALID]);
    const r = await lensCall('otto.skin-compose-v1', REQ, h.deps);
    expect(h.opts[0].token).toBe('lens-token');
    const sent = h.create.mock.calls[0][0];
    expect(sent).toMatchObject({ surfaceId: 'otto.skin-compose-v1', correlationId: 'otto-skin-1', vendorOptions: { thinking: { type: 'between_tools' } } });
    expect(sent.lightSourceIdOverride).toBeUndefined();
    expect(r).toMatchObject({ model: 'claude-sonnet-5-5', keyUsed: 'personal', eventId: 'evt-1' });
    expect(toolResult(r, 'compose_skin')).toEqual({ safe: true, name: 'Meta Knight' });
  });

  it('puts the image on the wire in the lens shape', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    expect(h.create.mock.calls[0][0].messages).toEqual([{
      role: 'user',
      content: [
        { kind: 'image', source: { type: 'base64', mediaType: 'image/webp', data: IMAGE_B64 } },
        { kind: 'text', text: 'Build an Otto skin from this image.' },
      ],
    }]);
  });

  it('pins model and personal key only when the call asks to', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', { ...REQ, pinModel: true }, h.deps);
    expect(h.create.mock.calls[0][0].lightSourceIdOverride).toBe('anthropic/claude-sonnet/5-5/personal');
  });

  it('generates a correlation id when the caller has none', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', { ...REQ, correlationId: undefined }, h.deps);
    expect(h.create.mock.calls[0][0].correlationId).toMatch(/^otto-/);
  });

  it('refuses an empty system prompt and a missing token', async () => {
    await expect(lensCall('otto.skin-compose-v1', { ...REQ, system: '  ' }, harness([VALID]).deps)).rejects.toThrow('system is required');
    delete process.env.HOLONOGRAPH_AGENT_TOKEN;
    const h = harness([VALID]);
    await expect(lensCall('otto.skin-compose-v1', REQ, h.deps)).rejects.toThrow('HOLONOGRAPH_AGENT_TOKEN unset');
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe('forced tool on Sonnet 5.5 (the lens adapts it, 0.45.1)', () => {
  it('sends the forced choice and the output cap as asked (the lens floors it, 0.46.0), and adds no adapter columns', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    const sent = h.create.mock.calls[0][0];
    expect(sent.toolChoice).toEqual({ type: 'tool', name: 'compose_skin' });
    expect(sent.systemOverride).not.toContain('Respond ONLY');
    expect(sent.maxOutputTokens).toBe(REQ.maxTokens);
    expect(h.reportOutcome.mock.calls[0][0].substrateColumns['light_source.tool_choice_compat']).toBeUndefined();
  });

  it('keeps a forced choice on a model that takes one', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', { ...REQ, model: 'claude-haiku-5-5' }, h.deps);
    expect(h.create.mock.calls[0][0].toolChoice).toEqual({ type: 'tool', name: 'compose_skin' });
  });

  it('never fabricates: a reply with no call comes back as it is (the lens has already nudged)', async () => {
    const h = harness([{ ...VALID, content: [{ kind: 'text', text: 'no' }] }]);
    const r = await lensCall('otto.skin-compose-v1', REQ, h.deps);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(toolResult(r, 'compose_skin')).toBeNull();
  });

  it('a forced call is one call whatever its input (strict tools get schema-valid input), and owes one verdict', async () => {
    const h = harness([{ ...VALID, content: [{ kind: 'tool_use', toolUseId: 't', toolName: 'compose_skin', input: { safe: true } }] }]);
    const r = await lensCall('otto.skin-compose-v1', REQ, h.deps);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0].tools).toEqual([TOOL]);   // as given: a strict tool's `strict` reaches the lens
    expect(toolResult(r, 'compose_skin')).toEqual({ safe: true });
    expect(h.deps.enqueueJudge).toHaveBeenCalledTimes(1);
  });
});

describe('image bytes stay out of every text record', () => {
  it('leaves the event with the image identity and no bytes', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    const out = h.reportOutcome.mock.calls[0][0];
    expect(JSON.stringify(out)).not.toContain(IMAGE_B64);
    expect(out.substrateColumns).toMatchObject({
      'grounding.image_sha256': IMAGE_SHA, 'grounding.image_bytes': String(Buffer.from(IMAGE_B64, 'base64').length),
      'grounding.image_media_type': 'image/webp', 'grounding.image_count': '1',
    });
  });

  it('leaves the job document with a reference, and hands the real image to the queue apart', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    const [job, images] = (h.deps.enqueueJudge as any).mock.calls[0];
    expect(JSON.stringify(job)).not.toContain(IMAGE_B64);
    expect(job.surfaceInput).toContain('image_redacted');
    expect(job.surfaceInput).toContain(IMAGE_SHA);
    expect(images).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/webp', data: IMAGE_B64 } }]);
  });

  it('hashes the redacted request, so user_hash never moves on the raw bytes alone', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    const { user_hash } = h.reportOutcome.mock.calls[0][0].substrateColumns;
    const redacted = JSON.stringify([{ role: 'user', content: [
      { type: 'image_redacted', sha256: IMAGE_SHA, bytes: Buffer.from(IMAGE_B64, 'base64').length, media_type: 'image/webp' },
      { type: 'text', text: 'Build an Otto skin from this image.' },
    ] }]);
    expect(user_hash).toBe(createHash('sha256').update(redacted, 'utf8').digest('hex'));
  });
});

describe('the event', () => {
  it('stamps the swarm columns, the rubric version and the agent cohort', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    const out = h.reportOutcome.mock.calls[0][0];
    expect(out.substrateColumns).toMatchObject({
      'swarm.origin': 'otto', 'swarm.executor': 'otto', 'swarm.exchange_routed': 'false', 'swarm.key_choice': 'personal', 'swarm.intent': 'otto-skin',
      'light_source.model': 'anthropic/claude-sonnet/5-5', 'cohort.agent': 'otto', prompt_hash_algo: 'canon-v1/sha256',
      'prompt_versions.skin_compose_judged': createHash('sha256').update(OTTO_SKIN_RUBRIC, 'utf8').digest('hex').slice(0, 16),
    });
    expect(out.cohortTags).toEqual(expect.arrayContaining(['swarm.origin=otto', 'agent=otto', 'judge.pending=skin_compose_judged']));
  });

  it('hashes what the caller asked, not the adapted request', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    expect(h.reportOutcome.mock.calls[0][0].substrateColumns.system_hash).toBe(createHash('sha256').update('SYS', 'utf8').digest('hex'));
  });
});

describe('the judge job', () => {
  it('reads what the caller wrote, not the compat instruction', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    expect((h.deps.enqueueJudge as any).mock.calls[0][0]).toMatchObject({
      kind: 'quality', judgeSurfaceId: 'otto.skin-compose.quality-v1', dimensionIds: ['skin_compose_judged'], rubric: OTTO_SKIN_RUBRIC,
      subjectEventId: 'evt-1', subjectSurfaceId: 'otto.skin-compose-v1', surfaceSystem: 'SYS',
      output: JSON.stringify({ safe: true, name: 'Meta Knight' }),
    });
  });

  it('gets the caller substrate as its grounding, not the image columns', async () => {
    const h = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, h.deps);
    const { groundingFacts } = (h.deps.enqueueJudge as any).mock.calls[0][0];
    expect(groundingFacts).toContain('agent: otto');
    expect(groundingFacts).not.toContain('sha256');
  });

  it('is skipped by the kill switch, and when no event landed', async () => {
    process.env.SWARM_JUDGE_DISABLED = 'true';
    const off = harness([VALID]);
    await lensCall('otto.skin-compose-v1', REQ, off.deps);
    expect(off.deps.enqueueJudge).not.toHaveBeenCalled();
    delete process.env.SWARM_JUDGE_DISABLED;

    const lost = harness([VALID], vi.fn(async () => { throw new Error('lens down'); }));
    const r = await lensCall('otto.skin-compose-v1', REQ, lost.deps);
    expect(r.eventId).toBeUndefined();
    expect(toolResult(r, 'compose_skin')).not.toBeNull();
    expect(lost.deps.enqueueJudge).not.toHaveBeenCalled();
  });

  it('never fails the answer when queuing fails', async () => {
    const h = harness([VALID]);
    (h.deps.enqueueJudge as any).mockRejectedValueOnce(new Error('firestore down'));
    await expect(lensCall('otto.skin-compose-v1', REQ, h.deps)).resolves.toMatchObject({ eventId: 'evt-1' });
  });
});

describe('no fallback', () => {
  it('throws when the lens answers not ok, after leaving a trace of the failure', async () => {
    const h = harness([{ ok: false, error: { type: 'server', message: 'no route' } }]);
    await expect(lensCall('otto.skin-compose-v1', REQ, h.deps)).rejects.toThrow('lens call not ok');
    expect(h.reportOutcome.mock.calls[0][0].dimensions[0]).toMatchObject({ passed: false, actual: 'vendor_error' });
  });

  it('throws when the lens is unreachable', async () => {
    const h = harness([VALID]);
    h.create.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(lensCall('otto.skin-compose-v1', REQ, h.deps)).rejects.toThrow('ECONNRESET');
    expect(h.create).toHaveBeenCalledTimes(1);
  });
});

describe('two channels: the lens, and Cloud Trace', () => {
  const HEADERS = { Authorization: 'Bearer t', 'x-goog-user-project': 'demo-rupert-otto' };
  function traced(over: { create?: any; traceHeaders?: any; plan?: any } = {}) {
    const order: string[] = [];
    const built: any[] = [];
    const shutdown = vi.fn(async () => { order.push('shutdown'); });
    const create = over.create ?? (async () => ({ result: { result: VALID }, reportOutcome: async () => { order.push('report'); return 'evt-1'; } }));
    class HolonographClient { messages = { create }; shutdown = shutdown; constructor(o: any) { built.push(o); } }
    const enqueueJudge = vi.fn(async () => { order.push('judge'); });
    const deps: LensCallDeps = {
      loadClient: async () => ({ HolonographClient }), activeLensVersion: async () => 'lv-1', loadTypes: async () => ({}),
      plan: over.plan ?? planJudges, enqueueJudge, traceHeaders: over.traceHeaders ?? (async () => HEADERS),
    };
    return { deps, built, shutdown, order, enqueueJudge };
  }

  it("emits dual, serverless, on Otto's one stream, to Cloud Trace with the resource Google requires", async () => {
    const t = traced();
    await lensCall('otto.skin-compose-v1', REQ, t.deps);
    expect(t.built[0].emit).toMatchObject({
      mode: 'dual', deployment: 'serverless', streamId: TRACE_STREAM,
      otlp: { endpoint: TRACE_ENDPOINT, headers: HEADERS, resourceAttributes: { 'gcp.project_id': 'demo-rupert-otto', 'service.name': 'demo-rupert-otto' } },
    });
    expect(traceEmit(HEADERS).streamId).toBe('otto-lenscall');
    expect(TRACE_ENDPOINT).toBe('https://telemetry.googleapis.com/v1/traces');
  });

  it('flushes both channels once, after the event and before the judge is queued', async () => {
    const t = traced();
    await lensCall('otto.skin-compose-v1', REQ, t.deps);
    expect(t.order).toEqual(['report', 'shutdown', 'judge']);
  });

  it('flushes when the lens reports a failed call, and when the call throws', async () => {
    const failed = traced({ create: async () => ({ result: { result: { ok: false, error: { code: 'x' } } }, reportOutcome: async () => 'evt-f' }) });
    await expect(lensCall('otto.skin-compose-v1', REQ, failed.deps)).rejects.toThrow('lens call not ok');
    expect(failed.shutdown).toHaveBeenCalledTimes(1);
    const thrown = traced({ create: async () => { throw new Error('503'); } });
    await expect(lensCall('otto.skin-compose-v1', REQ, thrown.deps)).rejects.toThrow('503');
    expect(thrown.shutdown).toHaveBeenCalledTimes(1);
  });

  it("tells the channels' errors apart, as the real client reports them", () => {
    expect(channelOf([new Error('OTLPExporterError: Bad Request')])).toBe('trace');
    expect(channelOf(Object.assign(new Error('schema'), { name: 'HolonographHttpError' }))).toBe('lens');
    expect(channelOf(Object.assign(new Error('sampled'), { name: 'EventNotStoredError' }))).toBe('lens');
  });

  it('unit tests hold no Google credentials, so no live client here can send a span to Google', async () => {
    const { GoogleAuth } = await import('google-auth-library');
    await expect(new GoogleAuth().getAccessToken()).rejects.toThrow('no Google credentials in unit tests');
  });

  it('no Cloud Trace auth costs the span, never the call: the event goes to the lens only', async () => {
    const t = traced({ traceHeaders: async () => { throw new Error('metadata server down'); } });
    const r = await lensCall('otto.skin-compose-v1', REQ, t.deps);
    expect(r.eventId).toBe('evt-1');
    expect(t.built[0].emit).toBeUndefined();
    expect(t.enqueueJudge).toHaveBeenCalledTimes(1);
  });
});

// The real client in `dual`: the HTTP channel on the fake lens, the span on a local OTLP receiver. The exporter
// sends with node's http module, not fetch, so without a local receiver a test would reach Google.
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
  afterEach(() => { receiver.close(); vi.unstubAllGlobals(); });
  const COMPOSED = () => toolReply('compose_skin', { safe: true, name: 'Meta Knight' });
  const deps = (over: Partial<LensCallDeps> = {}): LensCallDeps => ({
    loadClient: async () => lensClient, activeLensVersion: async () => 'lv-1', loadTypes: async () => lensTypes,
    plan: planJudges, enqueueJudge: vi.fn(async () => {}), traceHeaders: async () => ({ Authorization: 'Bearer t' }), traceEndpoint: endpoint, ...over,
  });
  const spanAttrs = (body: any) => (body?.resourceSpans ?? []).flatMap((rs: any) => rs.scopeSpans.flatMap((ss: any) => ss.spans.flatMap((sp: any) => sp.attributes)));
  const resourceOf = (body: any) => Object.fromEntries((body?.resourceSpans?.[0]?.resource?.attributes ?? []).map((a: any) => [a.key, a.value?.stringValue]));

  it('stores the event on the lens and sends its span, before the call returns', async () => {
    const lens = fakeLens();
    lens.reply(COMPOSED());
    const r = await lensCall('otto.skin-compose-v1', REQ, deps());
    expect(r.eventId).toBeDefined();
    expect(lens.events).toHaveLength(1);
    expect(spans.length).toBeGreaterThan(0);
  });

  it("names Otto's project on the span resource, as Cloud Trace requires", async () => {
    fakeLens().reply(COMPOSED());
    await lensCall('otto.skin-compose-v1', REQ, deps());
    expect(resourceOf(spans[0])).toMatchObject({ 'gcp.project_id': 'demo-rupert-otto', 'service.name': 'demo-rupert-otto' });
  });

  it('sends no image bytes to Cloud Trace: the span carries the image identity only', async () => {
    fakeLens().reply(COMPOSED());
    await lensCall('otto.skin-compose-v1', REQ, deps());
    const sent = JSON.stringify(spans);
    expect(sent).not.toContain(IMAGE_B64);
    expect(spanAttrs(spans[0]).some((a: any) => a.value?.stringValue === IMAGE_SHA)).toBe(true);
  });

  it('drops the event id and queues no judge when the lens refuses the event: the answer stands', async () => {
    const lens = fakeLens();
    lens.reply(COMPOSED());
    lens.refuseEvents();
    const enqueueJudge = vi.fn(async () => {});
    const r = await lensCall('otto.skin-compose-v1', REQ, deps({ enqueueJudge }));
    expect(toolResult(r, 'compose_skin')).toEqual({ safe: true, name: 'Meta Knight' });
    expect(r.eventId).toBeUndefined();
    expect(enqueueJudge).not.toHaveBeenCalled();
    expect(spans.length).toBeGreaterThan(0);   // the refused event is still traced
  });

  it('fails the judge when the lens refuses the verdict, so the sweep retries it', async () => {
    const lens = fakeLens();
    lens.reply(toolReply('report_quality', { score: 8, rationale: 'r' }));
    lens.refuseEvents();
    const job: any = { judgeSurfaceId: 'otto.skin-compose.quality-v1', correlationId: 'otto-skin-1', runMode: 'production' };
    const client = await openLensClient(lensClient, { runMode: 'production', correlationId: 'otto-skin-1', model: 'claude-haiku-5-5' }, async () => 'lv-1', async () => ({}), endpoint);
    const judge = await mediatedJudge(job, undefined, client);
    await judge.client.messages.create({ system: 's', messages: [{ role: 'user', content: 'u' }] });
    const outcome = { dimensions: [{ dimensionId: 'skin_compose_judged', passed: true, expected: '>=7', actual: '8.00', score: 8 }] };
    await expect(judge.report(outcome)).rejects.toThrow('did not store');
    expect(spans.length).toBeGreaterThan(0);
  });
});

describe('shapes', () => {
  it('turns a string turn into a text block', () => {
    expect(toCanonicalMessages([{ role: 'user', content: 'hi' }])).toEqual([{ role: 'user', content: [{ kind: 'text', text: 'hi' }] }]);
  });

  it('names models the way the lens does', () => {
    expect(anthropicModelToCanonical('claude-sonnet-5-5')).toBe('anthropic/claude-sonnet/5-5');
    expect(anthropicModelToCanonical('claude-haiku-4-5-20251001')).toBe('anthropic/claude-haiku/4-5');
  });
});
