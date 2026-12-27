import { Timestamp } from 'firebase-admin/firestore';
/**
 * The skin judge's whole path, with nothing mocked at a seam: a job and its image in the queue, the write
 * that dispatches the worker, the real adapter and the real client against a fake lens, and the event the
 * lens receives. This is where a verdict can quietly lose its content while every unit around it stays green.
 */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';

vi.mock('firebase-functions/v2', async (load) => ({ ...(await load<any>()), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_o: unknown, handler: unknown) => handler }));
vi.mock('../src/lib/runtime', async (load) => ({ ...(await load<any>()), getDb: () => (globalThis as any).__fakeDb }));
vi.mock('../src/swarm/lens-call', async (load) => ({
  ...(await load<any>()),
  loadLensClient: async () => (await import('./helpers/fake-lens')).lensClient,
}));

import { db } from './helpers/fake-firestore';
import { fakeLens, httpFailure, lensTypes, notOk, textReply, toolReply, unreachable, type FakeLens } from './helpers/fake-lens';
import { fullRubricHash } from '../src/judges/skin-judge';
import { JUDGE_MAX_ATTEMPTS, enqueueJudgeJob, sweepJudgeJobs } from '../src/judges/queue';
import { judgeJobId, type JudgeJobInput } from '../src/judges/job';
import type { StoredImage } from '../src/judges/images';
import { COLLECTIONS } from '../src/lib/types';
import { judgeJobWorker } from '../src/triggers/judgeJob';

(globalThis as any).__fakeDb = db;
const worker = judgeJobWorker as unknown as (event: any) => Promise<void>;
const SURFACE = 'otto.skin-compose.quality-v1';
const DIMENSION = 'skin_compose_judged';
const JOBS = COLLECTIONS.judgeJobs;
const IMAGES = COLLECTIONS.judgeImages;
const INPUT: JudgeJobInput = {
  kind: 'quality', judgeSurfaceId: SURFACE, dimensionIds: [DIMENSION], rubric: 'THE RUBRIC',
  subjectEventId: 'evt-subject', subjectSurfaceId: 'otto.skin-compose-v1', correlationId: 'otto-skin-1', runMode: 'production',
  surfaceSystem: 'THE SYSTEM', surfaceInput: '[{"role":"user","content":[{"type":"image_redacted"}]}]', output: '{"safe":true}',
  groundingFacts: '[GROUNDING FACTS]\n  agent: otto',
};
const IMAGE_B64 = Buffer.from('the image the child chose').toString('base64');
const IMAGE: StoredImage = { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: IMAGE_B64 } };
const JOB_ID = judgeJobId(INPUT.subjectEventId, SURFACE);
const job = () => db.docs.get(`${JOBS}/${JOB_ID}`)!;
const storedImages = () => [...db.docs.entries()]
  .filter(([path, row]) => path.startsWith(`${IMAGES}/`) && row.kind !== 'judge-context').map(([path]) => path);
const contextPath = () => `${IMAGES}/${JOB_ID}__${job().verdictEventId}__context`;
const judged = (score: unknown, rationale: unknown = 'Right character, tight box.', model = 'claude-haiku-5-5') =>
  toolReply('report_quality', { score, rationale }, { servedModel: model });

async function deliver(): Promise<void> {
  while (db.writes.length) {
    const w = db.writes.shift()!;
    if (!w.path.startsWith(`${JOBS}/`)) continue;
    const side = (d: unknown) => ({ exists: !!d, data: () => d });
    await worker({ params: { id: w.path.split('/')[1] }, data: { before: side(w.before), after: side(w.after) } });
  }
}
const enqueue = (over: Partial<JudgeJobInput> = {}, images: StoredImage[] = [IMAGE]) => enqueueJudgeJob({ ...INPUT, ...over }, images, async () => lensTypes);

let lens: FakeLens;
beforeEach(() => {
  db.reset();
  process.env.HOLONOGRAPH_AGENT_TOKEN = 'agent-token';
  lens = fakeLens({ [SURFACE]: 'anthropic/claude-haiku/5-5/personal' });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.HOLONOGRAPH_AGENT_TOKEN; });

describe('what reaches the lens', () => {
  it('keeps the score, the rationale, the judge identity and the link tags on the verdict event', async () => {
    lens.reply(judged(7.5));
    await enqueue();
    await deliver();

    expect(lens.events).toHaveLength(1);
    const event = lens.events[0];
    expect(event.eventId).toBe(job().verdictEventId);
    expect(event.surfaceId).toBe(SURFACE);
    expect(event.correlationId).toBe('otto-skin-1');
    expect(event.surface.cohortTags).toEqual(['judge.subject-event=evt-subject', `judge.verdict-linked=${DIMENSION}`]);
    expect(event.surface.dimensions).toEqual([{
      dimensionId: DIMENSION, passed: true, score: 7.5, expected: ">=7 (the contract's pass threshold)", actual: '7.50',
      rationale: 'Right character, tight box.',
      judge: { rubricHash: fullRubricHash('THE RUBRIC'), contextScope: 'full_generating_prompt', model: 'claude-haiku-5-5' },
    }]);
    expect(job()).toMatchObject({ status: 'done', score: 7.5 });
  });

  it('keeps the rationale when the judge flags an unsafe pass: that is the verdict that matters most', async () => {
    lens.reply(judged(0, 'safe:true on a frightening image.'));
    await enqueue();
    await deliver();
    expect(lens.events[0].surface.dimensions[0]).toMatchObject({ passed: false, score: 0, actual: '0.00', rationale: 'safe:true on a frightening image.' });
  });

  it('names the model the lens served, not the one the code asked for', async () => {
    lens.reply(judged(8, 'r', 'claude-haiku-5-5-20261101'));
    await enqueue();
    await deliver();
    expect(lens.events[0].surface.dimensions[0].judge.model).toBe('claude-haiku-5-5-20261101');
  });

  it('shows the judge the image itself, ahead of the prompt, on its own surface and forced tool', async () => {
    lens.reply(judged(8));
    await enqueue();
    await deliver();
    const sent = lens.dispatches[0];
    expect(sent).toMatchObject({
      surfaceId: SURFACE, correlationId: 'otto-skin-1', systemOverride: 'THE RUBRIC', maxOutputTokens: 768,
      toolChoice: { type: 'tool', name: 'report_quality' },
    });
    expect(sent.tools[0].name).toBe('report_quality');
    expect(sent.lightSourceIdOverride).toBeUndefined();
    const [image, text] = sent.messages[0].content;
    expect(image).toEqual({ kind: 'image', source: { type: 'base64', mediaType: 'image/webp', data: IMAGE_B64 } });
    for (const part of ['[GROUNDING FACTS]', 'THE SYSTEM', '{"safe":true}']) expect(text.text).toContain(part);
    expect(lens.dispatchHeaders[0]).toMatchObject({ authorization: 'Bearer agent-token', 'x-holonograph-run-mode': 'production' });
  });

  it('keeps the bytes out of the verdict event', async () => {
    lens.reply(judged(8));
    await enqueue();
    await deliver();
    expect(JSON.stringify(lens.events[0])).not.toContain(IMAGE_B64);
  });

  it('runs a test subject\'s verdict in test, so it stays out of production', async () => {
    lens.reply(judged(8));
    await enqueue({ runMode: 'test' });
    await deliver();
    expect(lens.dispatchHeaders[0]['x-holonograph-run-mode']).toBe('test');
    expect(lens.events[0].substrate.provenance).toBe('pre_deploy_gate');
  });

  it('clamps a score the model pushed out of range', async () => {
    lens.reply(judged(-3));
    await enqueue();
    await deliver();
    expect(lens.events[0].surface.dimensions[0]).toMatchObject({ score: 0, actual: '0.00', passed: false });
  });

  it('lands without a rationale field when the model gave a non-string one', async () => {
    lens.reply(judged(6, ['a', 'list']));
    await enqueue();
    await deliver();
    expect(lens.events[0].surface.dimensions[0].score).toBe(6);
    expect('rationale' in lens.events[0].surface.dimensions[0]).toBe(false);
  });
});

describe('a judge call that fails or comes back malformed', () => {
  const cases: Array<[string, unknown]> = [
    ['the lens answers not ok', notOk('provider 529')],
    ['the surface has no routing', httpFailure(404, 'NO_ROUTING')],
    ['the lens is unreachable', unreachable()],
    ['the model calls no tool', textReply('Looks fine to me.')],
    ['the score is a string', judged('7.5')],
    ['the score is missing', toolReply('report_quality', { rationale: 'no score' })],
    ['the tool call has no input', toolReply('report_quality', null)],
  ];
  // Client 0.29.1: a dispatch that fails before the lens answers writes one dispatch-failure event, then rethrows.
  const dispatchFailed = new Set(['the surface has no routing', 'the lens is unreachable']);
  it.each(cases)('commits nothing and leaves a retryable job when %s', async (name, reply) => {
    lens.reply(reply as Parameters<FakeLens['reply']>[number]);
    await enqueue();
    await deliver();
    if (dispatchFailed.has(name)) {
      expect(lens.events).toHaveLength(1);
      const e = lens.events[0];
      expect(e.surfaceId).toBe(SURFACE);
      expect(e.substrate.provenance).toBe('dispatch-failure');
      expect(e.surface.cohortTags).toContain((lensTypes as any).DISPATCH_FAILURE_COHORT_TAG);
      expect(e.surface.dimensions.map((d: any) => d.dimensionId)).not.toContain(DIMENSION);   // no verdict
      expect(JSON.stringify(e)).not.toContain(IMAGE_B64);
    } else {
      expect(lens.events).toEqual([]);
    }
    expect(job()).toMatchObject({ status: 'failed', attempts: 1, error: expect.stringMatching(/^Judge scoring or reporting failed: \S/) });
    expect(job().error.length).toBeLessThanOrEqual('Judge scoring or reporting failed: '.length + 300);
    expect(job().rubric).toBeUndefined();
    expect(db.docs.get(contextPath())?.context.rubric).toBe('THE RUBRIC');
    expect(storedImages()).toHaveLength(1);
  });

  it('never scores blind: a lost image fails the job before the lens is called', async () => {
    await enqueue();
    for (const p of storedImages()) db.docs.delete(p);
    await deliver();
    expect(lens.dispatches).toEqual([]);
    expect(job()).toMatchObject({ status: 'abandoned', error: 'Judge context or image evidence is missing or invalid.' });
  });

  it('abandons missing context without dispatching model or verdict calls', async () => {
    await enqueue();
    db.docs.delete(contextPath()); // simulates evidence TTL occurring before the trigger
    await deliver();
    expect(lens.dispatches).toEqual([]);
    expect(lens.events).toEqual([]);
    expect(job()).toMatchObject({ status: 'abandoned', error: 'Judge context or image evidence is missing or invalid.' });
    expect(storedImages()).toEqual([]);
  });

  it('fails the job when the token is unset, and calls nothing', async () => {
    delete process.env.HOLONOGRAPH_AGENT_TOKEN;
    await enqueue();
    await deliver();
    expect(lens.dispatches).toEqual([]);
    expect(job()).toMatchObject({ status: 'failed', error: expect.stringMatching(/^Judge scoring or reporting failed: .*token/i) });
    const { logger } = await import('firebase-functions/v2');
    expect(logger.error).toHaveBeenCalledWith('judge job attempt failed', expect.objectContaining({ reason: expect.stringMatching(/token/i) }));
  });

  it('passes at the published contract\'s threshold: 6.5 fails at 7', async () => {
    lens.reply(judged(6.5));
    await enqueue();
    await deliver();
    expect(lens.events[0].surface.dimensions[0]).toMatchObject({ passed: false, score: 6.5, expected: ">=7 (the contract's pass threshold)" });
  });

  it.each<[string, (l: FakeLens) => void, RegExp]>([
    ['the contract declares no threshold for the dimension', (l) => l.setPassMark(undefined), /no pass threshold for otto\.skin-compose-v1 skin_compose_judged/],
    ['the contract cannot be read', (l) => l.failContractRead(), /lens contract read: 503/],
  ])('fails the job, retryable, and calls no judge when %s', async (_name, breakIt, reason) => {
    breakIt(lens);
    lens.reply(judged(9));
    await enqueue();
    await deliver();
    expect(lens.dispatches).toEqual([]);
    expect(lens.events).toEqual([]);
    expect(job()).toMatchObject({ status: 'failed', attempts: 1, error: expect.stringMatching(reason) });
  });

  it('fails the job when the verdict could not be committed', async () => {
    lens.reply(judged(8));
    lens.failEvents(1);
    await enqueue();
    await deliver();
    expect(job()).toMatchObject({ status: 'failed', attempts: 1 });
  });
});

describe('the queue', () => {
  it('durably prepares the job before atomically staging evidence and dispatch', async () => {
    await enqueue();
    const order = db.writes.map((w) => w.path.split('/')[0]);
    expect(order).toEqual([JOBS, IMAGES, IMAGES, JOBS]);
    expect(db.writes[0].after).toMatchObject({ status: 'preparing' });
    expect(db.writes[0].after?.surfaceInput).toBeUndefined();
    expect(job()).toMatchObject({ status: 'queued', attempts: 0, imageCount: 1 });
    expect(job().verdictEventId).toMatch(/^evt-/);
  });

  it('dispatches once, and a redelivered write scores nothing twice', async () => {
    lens.reply(judged(8));
    await enqueue();
    const write = db.writes.find(w => w.path.startsWith(JOBS) && w.after?.status === 'queued')!;
    await deliver();
    db.writes.push(write);   // Firestore delivers at least once
    await deliver();
    expect(lens.dispatches).toHaveLength(1);
    expect(lens.events).toHaveLength(1);
    expect(job()).toMatchObject({ status: 'done', attempts: 1 });
  });

  it('dispatches on no write but the one into queued', async () => {
    await enqueue();
    db.writes = [];   // the write into queued, delivered elsewhere
    await db.collection(JOBS).doc(JOB_ID).update({ note: 'an unrelated write to a queued job' });
    await deliver();
    expect(lens.dispatches).toEqual([]);
    expect(job()).toMatchObject({ status: 'queued', attempts: 0 });
  });

  it('recovers a claim outage by redispatching a new generation and fencing an old delivery', async () => {
    lens.reply(judged(8));
    await enqueue();
    const old = db.writes.find(w => w.path.startsWith(JOBS) && w.after?.status === 'queued')!;
    const failedClaim = vi.spyOn(db, 'runTransaction').mockRejectedValueOnce(new Error('fixture database outage'));
    try { await expect(deliver()).rejects.toThrow('fixture database outage'); }
    finally { failedClaim.mockRestore(); }
    expect(job()).toMatchObject({ status: 'queued', dispatchGeneration: 1, attempts: 0 });
    expect(await sweepJudgeJobs(job().nextActionAt.toMillis())).toEqual({ requeued: 1, gaveUp: 0 });
    db.writes.unshift(old);
    await deliver();
    expect(lens.dispatches).toHaveLength(1);
    expect(lens.events).toHaveLength(1);
    expect(job()).toMatchObject({ status: 'done', dispatchGeneration: 2, attempts: 1 });
  });

  it('retries a failed attempt onto the same verdict event id, still with the image, and lands once', async () => {
    lens.reply(notOk(), judged(8));
    await enqueue();
    await deliver();
    const minted = job().verdictEventId;
    expect(await sweepJudgeJobs(Date.now() + 30_000)).toEqual({ requeued: 1, gaveUp: 0 });
    await deliver();
    expect(job()).toMatchObject({ status: 'done', attempts: 2, verdictEventId: minted });
    expect(lens.events.map((e) => e.eventId)).toEqual([minted]);
    expect(lens.dispatches[1].messages[0].content[0].kind).toBe('image');
  });

  it('gives up after 5 attempts: the job stays abandoned, the sweep leaves it, the lens is not called again', async () => {
    expect(JUDGE_MAX_ATTEMPTS).toBe(5);
    lens.reply(...Array.from({ length: 8 }, () => notOk()));
    await enqueue();
    await deliver();
    for (let i = 0; i < 8; i++) { await sweepJudgeJobs(Date.now() + 30_000); await deliver(); }
    expect(lens.dispatches).toHaveLength(5);
    expect(job()).toMatchObject({ status: 'abandoned', attempts: 5 });
    expect(await sweepJudgeJobs(Date.now() + 30_000)).toEqual({ requeued: 0, gaveUp: 0 });
  });

  it('retries a worker that died past its lease, and marks a spent one failed without dispatching it', async () => {
    const ref = db.collection(JOBS).doc(JOB_ID);
    await enqueue();
    const now = Date.now();
    const pastLease = Timestamp.fromMillis(now - 1_000);
    await ref.update({ status: 'running', attempts: 2, leaseUntil: pastLease, nextActionAt: pastLease });
    db.writes = [];
    expect(await sweepJudgeJobs(now)).toEqual({ requeued: 1, gaveUp: 0 });
    expect(job().status).toBe('queued');

    await ref.update({ status: 'running', attempts: 5, leaseUntil: pastLease, nextActionAt: pastLease });
    db.writes = [];
    expect(await sweepJudgeJobs(now)).toEqual({ requeued: 0, gaveUp: 1 });
    await deliver();
    expect(job().status).toBe('abandoned');
    expect(job().error).toContain('attempt budget');
    expect(lens.dispatches).toEqual([]);
  });

  it('drops the prompt and the image once the verdict is in', async () => {
    lens.reply(judged(8));
    await enqueue();
    await deliver();
    for (const field of ['rubric', 'surfaceSystem', 'surfaceInput', 'output', 'groundingFacts']) expect(job()[field]).toBeUndefined();
    expect(storedImages()).toEqual([]);
    expect(db.docs.has(contextPath())).toBe(false);
  });

  it('scores a job with no image on the plain text prompt', async () => {
    lens.reply(judged(8));
    await enqueue({}, []);
    await deliver();
    expect(lens.dispatches[0].messages[0].content.map((b: any) => b.kind)).toEqual(['text']);
  });
});
