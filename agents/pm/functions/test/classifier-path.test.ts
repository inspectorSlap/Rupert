import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const lens = vi.hoisted(() => ({ deps: null as any }));
const cfg = vi.hoisted(() => ({ emailReflectionEnabled: false }));
vi.mock('../src/platform/lens-call', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surfaceId: any, req: any) => actual.lensCall(surfaceId, req, lens.deps) };
});
vi.mock('../src/firestore/admin', () => ({ db: { runTransaction: async () => false, collection: () => ({ doc: () => ({}) }) }, admin: {} }));
vi.mock('../src/firestore/config', () => ({
  getConfig: async () => ({ classificationModel: 'claude-sonnet-5', chatModel: 'claude-sonnet-5-5', claudeRetryDelaysMs: [0, 0], emailReflectionEnabled: cfg.emailReflectionEnabled }),
}));
vi.mock('../src/firestore/db', () => ({ getClickUpListsMap: async () => ({}) }));
vi.mock('../src/firestore/traces', () => ({ saveTrace: vi.fn(async () => {}) }));
vi.mock('../src/classifier/prompt', () => ({
  buildClassificationPrompt: async () => ({ system: 'CLASSIFY', user: 'THE EMAIL', priorTurnCount: 2, senderBrandSingleList: null, compactionRatio: undefined, compactionMode: undefined }),
}));
vi.mock('../src/classifier/substrate-versions', () => ({ computeVersionSubstrate: async () => ({ 'prompt_versions.classifier': 'v1' }) }));
vi.mock('../src/platform/state-conditional-substrate', () => ({ computeStateConditionalSubstrate: async () => ({ sender_is_operator: 'false' }) }));

import { FakeLens, lensDeps, overloaded, text, toolCall, type LensReply } from './helpers/fake-lens';
import { callClassifierViaSwarm, classifyEmail } from '../src/classifier/classify';
import { LensVendorError } from '../src/platform/lens-call';
import { saveTrace } from '../src/firestore/traces';

const EMAIL = { messageId: 'm-1', threadId: 't-1', subject: 'Subject', fromEmail: 'a@example.com', from: 'A', body: 'Body', sender: { brand: 'b1' } } as any;
const VERDICT = { action: 'monitor', list: null, task: null, reasoning: 'nothing to do', confidence: 'high' };
const PARAMS = { model: 'claude-sonnet-5', max_tokens: 1024, system: 'S', messages: [{ role: 'user' as const, content: 'U' }] };

let fake: FakeLens;
const answers = (...replies: LensReply[]) => fake.reply(...replies);

beforeEach(() => {
  vi.clearAllMocks();
  cfg.emailReflectionEnabled = false;
  process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
});
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

describe('a classification that works', () => {
  it('returns the parsed verdict and writes its trace', async () => {
    answers(text(JSON.stringify(VERDICT)));
    await expect(classifyEmail(EMAIL)).resolves.toMatchObject({ action: 'monitor', label: 'monitor', reasoning: 'nothing to do', confidence: 'high' });
    expect(saveTrace).toHaveBeenCalledTimes(1);
  });

  it('reaches the lens pinned to the configured model on the work key, with its columns', async () => {
    answers(text(JSON.stringify(VERDICT)));
    await classifyEmail(EMAIL);
    expect(fake.requests[0]).toMatchObject({ surfaceId: 'pm.classifier-v1', lightSourceIdOverride: 'anthropic/claude-sonnet/5/work', systemOverride: 'CLASSIFY' });
    expect(fake.events[0].substrate.columns).toMatchObject({
      classification_model_anthropic: 'claude-sonnet-5', config_field: 'classificationModel', prior_thread_turns_included: '2',
      sender_is_operator: 'false', 'prompt_versions.classifier': 'v1',
    });
  });

  it('owes the classifier judge', async () => {
    answers(text(JSON.stringify(VERDICT)));
    await classifyEmail(EMAIL);
    expect(fake.events[0].surface.cohortTags).toContain('judge.pending=classification_quality_judged');
    expect(lens.deps.enqueueJudge).toHaveBeenCalledTimes(1);
  });
});

describe('a failed call reaches the review queue by throwing', () => {
  it.each([
    ['an unreachable lens', { network: 'ECONNRESET' }, 'ECONNRESET'],
    ['a lens 500', { http: 500, error: 'lens exploded' }, 'lens exploded'],
    ['an expired token', { http: 401, error: 'bad token' }, 'bad token'],
  ])('%s throws at once, with no retry', async (_n, reply, message) => {
    answers(reply as LensReply);
    await expect(classifyEmail(EMAIL)).rejects.toThrow(message);
    expect(fake.requests).toHaveLength(1);
    expect(saveTrace).not.toHaveBeenCalled();
  });

  it('a vendor failure that isn\'t overload throws at once', async () => {
    answers({ ok: false, error: { type: 'invalid-request', message: 'prompt too long', retryable: false }, vendorMetadata: { anthropicStatus: 400 } });
    await expect(classifyEmail(EMAIL)).rejects.toBeInstanceOf(LensVendorError);
    expect(fake.requests).toHaveLength(1);
  });
});

describe('an overloaded model', () => {
  it('retries the delays the config gives, on the same model', async () => {
    answers(overloaded(529), overloaded(529), text(JSON.stringify(VERDICT)));
    const { meta } = await callClassifierViaSwarm(PARAMS, 'claude-sonnet-5-5');
    expect(fake.requests.map((r) => r.lightSourceIdOverride)).toEqual(Array(3).fill('anthropic/claude-sonnet/5/work'));
    expect(meta.modelUsed).toBe('claude-sonnet-5');
  });

  it('is recognised from the vendor code alone when the lens sends no status', async () => {
    answers(overloaded(), text(JSON.stringify(VERDICT)));
    await callClassifierViaSwarm(PARAMS);
    expect(fake.requests).toHaveLength(2);
  });

  it('escalates to the fallback model, pinned on the same key, once the retries are spent', async () => {
    answers(overloaded(529), overloaded(529), overloaded(529), text(JSON.stringify(VERDICT)));
    const { meta } = await callClassifierViaSwarm(PARAMS, 'claude-sonnet-5-5');
    expect(fake.requests).toHaveLength(4);
    expect(fake.requests[3].lightSourceIdOverride).toBe('anthropic/claude-sonnet/5-5/work');
    expect(meta.modelUsed).toBe('claude-sonnet-5-5');
  });

  it('throws a plain message when both models are overloaded, naming both', async () => {
    answers(...Array(4).fill(overloaded(529)));
    await expect(callClassifierViaSwarm(PARAMS, 'claude-sonnet-5-5')).rejects.toThrow('tried claude-sonnet-5 and claude-sonnet-5-5');
  });

  it('throws after the retries when there is no fallback', async () => {
    answers(...Array(3).fill(overloaded(529)));
    await expect(callClassifierViaSwarm(PARAMS)).rejects.toThrow('temporarily overloaded');
  });

  it('writes a failed event for every attempt, so the outage shows on the lens', async () => {
    answers(overloaded(529), text(JSON.stringify(VERDICT)));
    await callClassifierViaSwarm(PARAMS);
    expect(fake.events.map((e) => e.surface.passed)).toEqual([false, true]);
  });
});

describe('a reply that answered but can\'t be used', () => {
  it.each([
    ['empty', { content: [] }, 'Unexpected response type'],
    ['a tool call instead of text', toolCall('report', VERDICT), 'Unexpected response type'],
    ['prose', text('I think this one is fine.'), 'Cannot parse JSON'],
    ['JSON of the wrong shape', text('{"action":"launch"}'), 'failed schema validation'],
  ])('%s throws, so the email goes to the review queue', async (_n, reply, message) => {
    answers(reply as LensReply);
    await expect(classifyEmail(EMAIL)).rejects.toThrow(message);
    expect(saveTrace).not.toHaveBeenCalled();
  });
});

describe('the reflection pass', () => {
  const REFLECTED = { ...VERDICT, reasoning: 'on reflection, still nothing to do' };
  beforeEach(() => { cfg.emailReflectionEnabled = true; });

  it('replaces the first pass when it validates', async () => {
    answers(text(JSON.stringify(VERDICT)), text(JSON.stringify(REFLECTED)));
    expect((await classifyEmail(EMAIL)).reasoning).toBe(REFLECTED.reasoning);
    expect(fake.requests[1].surfaceId).toBe('pm.classifier-reflection-v1');
  });

  it.each([
    ['fails', { http: 500 }],
    ['passes on a vendor failure', overloaded(529)],
    ['comes back empty', { content: [] }],
    ['comes back as prose', text('looks right')],
    ['comes back malformed', text('{"action":"launch"}')],
  ])('keeps the first pass when the call %s', async (_n, reply) => {
    answers(text(JSON.stringify(VERDICT)), reply as LensReply);
    expect((await classifyEmail(EMAIL)).reasoning).toBe('nothing to do');
  });
});
