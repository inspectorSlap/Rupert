/** The async skin judge: the instrument is unchanged, it sees the image, and a verdict lands on its own event. */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { RUBRIC } from '../src/judges/rubrics/otto.skin-compose.quality-v1';
import { extractJudgeableOutput, formatGroundingFacts, fullRubricHash, runLifeQualityJudge, type JudgeResult } from '../src/judges/skin-judge';
import { chunkBase64, joinChunks, type StoredImage } from '../src/judges/images';
import { contractPassMark, judgeJobId, shouldDispatchJudge, verdictOutcome, type JudgeJob } from '../src/judges/job';
import { retryAction } from '../src/judges/queue';
import { contractPassMarkFor, mediatedJudge, runJudgeJob, scoreJudgeJob, type JudgeWorkerDeps } from '../src/judges/worker';

const IMAGE: StoredImage = { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AAAA' } };
const JOB: JudgeJob = {
  kind: 'quality', subjectEventId: 'evt-subject', subjectSurfaceId: 'otto.skin-compose-v1', judgeSurfaceId: 'otto.skin-compose.quality-v1',
  dimensionIds: ['skin_compose_judged'], correlationId: 'c1', runMode: 'production', rubric: 'R', surfaceSystem: 'S', surfaceInput: 'I', output: 'O',
  groundingFacts: '', verdictEventId: 'evt-verdict', imageCount: 1, status: 'running', attempts: 1,
};
const SCORED: JudgeResult = { ok: true, score: 7.5, rationale: 'fine', latencyMs: 1, servedModel: 'claude-haiku-5-5', rubricHash: 'h', contextScope: 'full_generating_prompt' };
const scoring = (score: unknown) => ({ messages: { create: vi.fn(async (_: any) => ({ content: [{ type: 'tool_use', input: { score, rationale: 'r' } }], model: 'claude-haiku-5-5' })) } });

describe('the instrument', () => {
  it('keeps the frozen rubric, byte for byte: a change here is a new judge', () => {
    // The text with the example settings: only the child's name and age differ from one family to the next.
    expect(createHash('sha256').update(RUBRIC, 'utf8').digest('hex'))
      .toBe('52b221b63e7e367705db902290e0685d8e6218727af2e39af97934ce70962992');
  });

  it('asks the same question on the same forced tool, with the image in front of it', async () => {
    const client = scoring(11);
    const r = await runLifeQualityJudge('RUBRIC', 'SYSTEM', 'INPUT', 'OUTPUT', client, '[GROUNDING FACTS]', [IMAGE]);
    const p = client.messages.create.mock.calls[0][0];
    expect(p).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 768, system: 'RUBRIC', tool_choice: { type: 'tool', name: 'report_quality' } });
    expect(p.tools[0].name).toBe('report_quality');
    expect(p.messages[0].content[0]).toEqual(IMAGE);
    expect(p.messages[0].content[1].text).toBe(
      '[GROUNDING FACTS]\n\n─── SURFACE INPUT (system prompt + data it processed) ───\n\n[SYSTEM]\nSYSTEM\n\n[INPUT]\nINPUT\n\n' +
      '─── SURFACE OUTPUT ───\n\nOUTPUT\n\nRate this output per the rubric. Return a single tool call.',
    );
    expect(r).toMatchObject({ ok: true, score: 10, servedModel: 'claude-haiku-5-5', rubricHash: fullRubricHash('RUBRIC'), contextScope: 'full_generating_prompt' });
  });

  it('formats grounding as the rest of the swarm\'s judges read it', () => {
    expect(formatGroundingFacts({ 'cohort.agent': 'otto', other: 1 })).toBe(
      "[GROUNDING FACTS — the raw inputs the producer actually read (name: value, source). These are ground truth the producer may NOT have surfaced in its output; score the output against THESE, and flag any output that contradicts or misreads them.]\n  agent: otto",
    );
    expect(formatGroundingFacts({ other: 1 })).toBe('');
  });

  it('reads the compose_skin input as the output, and nothing on a turn without it', () => {
    const content = [{ type: 'text', text: 'hmm' }, { type: 'tool_use', name: 'compose_skin', input: { safe: true } }];
    expect(extractJudgeableOutput(content, 'tool', 'compose_skin')).toBe('{"safe":true}');
    expect(extractJudgeableOutput([{ type: 'text', text: 'hmm' }], 'tool', 'compose_skin')).toBe('');
  });
});

describe('the image on the way to the judge', () => {
  const rows = (data: string, size: number) => chunkBase64(data, size).map((d, chunk, all) => ({ image: 0, chunk, chunks: all.length, mediaType: 'image/webp', data: d }));

  it('survives chunking, in whatever order the rows come back', () => {
    const data = 'abcdefghij'.repeat(30);
    expect(chunkBase64(data, 40).every((c) => c.length <= 40)).toBe(true);
    const [only] = joinChunks(rows(data, 40).reverse(), 1);
    expect(only).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/webp', data } });
  });

  it('keeps a full-size image under the Firestore document limit', () => {
    expect(chunkBase64('x'.repeat(2_000_000)).every((c) => c.length < 1_000_000)).toBe(true);
  });

  it('refuses a partial image rather than judging blind', () => {
    expect(() => joinChunks(rows('abcdefghij'.repeat(30), 40).slice(1), 1)).toThrow('incomplete');
    expect(() => joinChunks([], 1)).toThrow('incomplete');
  });

  it('needs nothing when the job has no image', () => {
    expect(joinChunks([], 0)).toEqual([]);
  });
});

describe('verdictOutcome', () => {
  it('carries the subject dimension, the link tags and the id minted at enqueue', () => {
    const o = verdictOutcome(JOB, SCORED, 7);
    expect(o.eventId).toBe('evt-verdict');
    expect(o.cohortTags).toEqual(['judge.subject-event=evt-subject', 'judge.verdict-linked=skin_compose_judged']);
    expect(o.dimensions[0]).toMatchObject({
      dimensionId: 'skin_compose_judged', passed: true, score: 7.5, actual: '7.50', rationale: 'fine',
      expected: ">=7 (the contract's pass threshold)",
      judge: { rubricHash: 'h', contextScope: 'full_generating_prompt', model: 'claude-haiku-5-5' },
    });
  });

  it('passes at the mark it is given, and at no number of its own', () => {
    expect(verdictOutcome(JOB, { ...SCORED, score: 7 }, 7).dimensions[0].passed).toBe(true);
    expect(verdictOutcome(JOB, { ...SCORED, score: 6.5 }, 7).dimensions[0].passed).toBe(false);
    expect(verdictOutcome(JOB, { ...SCORED, score: 5 }, 7).dimensions[0].passed).toBe(false);
  });
});

describe('the pass threshold comes from the published contract', () => {
  const ORIGIN = 'https://lens.example.invalid';
  const ACTIVE = { versionId: 'lens-v-1' };
  const contractWith = (dimension: Record<string, unknown>) => ({
    agentId: 'rupert-swarm', routings: [],
    surfaces: [
      { id: 'otto.skin-compose-v1', dimensions: [{ id: 'mediation_completed' }, { id: 'skin_compose_judged', ...dimension }] },
      { id: 'otto.skin-compose.quality-v1', role: 'judge', dimensions: [{ id: 'skin_compose_judged', passThreshold: 2 }] },
    ],
  });
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  // The version read, then the snapshot: the shape the lens serves the whole contract in.
  const serve = (contract: unknown) => vi.fn(async (url: string) => (String(url).includes('/lens/snapshots/')
    ? json({ snapshot: { versionId: ACTIVE.versionId, surfaceContract: contract } })
    : String(url).includes('/aperture/contract/version') ? json(ACTIVE) : json({ error: 'not served' }, 404)));
  const report = () => vi.fn(async (o: any) => o.eventId as string);
  const run = (score: number) => runJudgeJob(JOB, 'job-1', {
    judge: async () => ({ client: scoring(score), report: report() }), images: async () => [IMAGE],
    passMark: contractPassMarkFor, score: scoreJudgeJob,
  });
  const verdict = async (score: number) => {
    const r = report();
    await runJudgeJob(JOB, 'job-1', {
      judge: async () => ({ client: scoring(score), report: r }), images: async () => [IMAGE],
      passMark: contractPassMarkFor, score: scoreJudgeJob,
    });
    return r.mock.calls[0][0].dimensions[0];
  };

  beforeEach(() => { vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', 'fixture-otto-token'); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('6.5 fails at the contract\'s 7, read from the producer surface\'s dimension', async () => {
    const fetch = serve(contractWith({ passThreshold: 7 }));
    vi.stubGlobal('fetch', fetch);
    expect(await verdict(6.5)).toMatchObject({ passed: false, score: 6.5, expected: ">=7 (the contract's pass threshold)" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${ORIGIN}/aperture/contract/version?agentId=rupert-swarm`, `${ORIGIN}/lens/snapshots/lens-v-1`,
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect((init as any).headers).toEqual({ Authorization: 'Bearer fixture-otto-token', 'x-holonograph-run-mode': 'production' });
    }
  });

  it('7 passes at the contract\'s 7', async () => {
    vi.stubGlobal('fetch', serve(contractWith({ passThreshold: 7 })));
    expect(await verdict(7)).toMatchObject({ passed: true, score: 7, expected: ">=7 (the contract's pass threshold)" });
  });

  it('reads the contract on every job: no cache', async () => {
    const fetch = serve(contractWith({ passThreshold: 7 }));
    vi.stubGlobal('fetch', fetch);
    await verdict(8);
    await verdict(8);
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/lens/snapshots/'))).toHaveLength(2);
  });

  it.each([
    ['no threshold on the dimension', contractWith({})],
    ['a threshold that is not a number', contractWith({ passThreshold: '7' })],
    ['no such dimension', { ...contractWith({}), surfaces: [{ id: 'otto.skin-compose-v1', dimensions: [{ id: 'mediation_completed' }] }] }],
    ['no such surface', { ...contractWith({}), surfaces: [] }],
    ['a summary-shaped surface (dimension ids only)', { ...contractWith({}), surfaces: [{ id: 'otto.skin-compose-v1', dimensionIds: ['skin_compose_judged'] }] }],
  ])('throws, so the job retries, before any judge call: %s', async (_case, contract) => {
    vi.stubGlobal('fetch', serve(contract));
    const judge = vi.fn();
    await expect(runJudgeJob(JOB, 'job-1', { judge, images: async () => [IMAGE], passMark: contractPassMarkFor, score: scoreJudgeJob }))
      .rejects.toThrow('no pass threshold for otto.skin-compose-v1 skin_compose_judged');
    expect(judge).not.toHaveBeenCalled();
  });

  it('throws, so the job retries, when the contract cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'down' }, 503)));
    await expect(run(9)).rejects.toThrow('lens contract read: 503');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/lens/snapshots/') ? json({ error: 'down' }, 503) : json(ACTIVE))));
    await expect(run(9)).rejects.toThrow('lens snapshot read: 503');
  });

  it('throws when the snapshot is not the active version\'s', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/lens/snapshots/')
      ? json({ snapshot: { versionId: 'other', surfaceContract: contractWith({ passThreshold: 7 }) } }) : json(ACTIVE))));
    await expect(run(9)).rejects.toThrow('no surface contract');
  });

  it('throws when the token is not bound', async () => {
    vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', '');
    vi.stubGlobal('fetch', serve(contractWith({ passThreshold: 7 })));
    await expect(run(9)).rejects.toThrow('HOLONOGRAPH_AGENT_TOKEN unset');
  });

  it('reads the mark straight off the contract', () => {
    expect(contractPassMark(contractWith({ passThreshold: 7 }), 'otto.skin-compose-v1', 'skin_compose_judged')).toBe(7);
    expect(() => contractPassMark(null, 'otto.skin-compose-v1', 'skin_compose_judged')).toThrow('no pass threshold');
  });
});

describe('job identity and dispatch', () => {
  it('keeps one job per judge on a subject', () => {
    expect(judgeJobId('e1', 'j')).not.toBe(judgeJobId('e2', 'j'));
  });

  it('dispatches only for a queued transition or a new queued generation', () => {
    expect(shouldDispatchJudge(null, { status: 'queued' })).toBe(true);
    expect(shouldDispatchJudge({ status: 'failed' }, { status: 'queued' })).toBe(true);
    expect(shouldDispatchJudge({ status: 'queued' }, { status: 'queued' })).toBe(false);
    expect(shouldDispatchJudge({ status: 'queued', dispatchGeneration: 1 }, { status: 'queued', dispatchGeneration: 2 })).toBe(true);
    expect(shouldDispatchJudge({ status: 'queued' }, { status: 'running' })).toBe(false);
    expect(shouldDispatchJudge({ status: 'running' }, null)).toBe(false);
  });
});

describe('retryAction', () => {
  it('re-queues a failed job with attempts left, and abandons a spent one', () => {
    expect(retryAction({ status: 'failed', attempts: 1 }, 0)).toBe('requeue');
    expect(retryAction({ status: 'failed', attempts: 5 }, 0)).toBe('give-up');
  });

  it('re-queues a dead worker past its lease, and gives up when attempts are spent', () => {
    expect(retryAction({ status: 'running', attempts: 2, leaseUntilMs: 100 }, 50)).toBe('leave');
    expect(retryAction({ status: 'running', attempts: 2, leaseUntilMs: 100 }, 200)).toBe('requeue');
    expect(retryAction({ status: 'running', attempts: 5, leaseUntilMs: 100 }, 200)).toBe('give-up');
  });

  it('waits for due time, then bounds queued redispatch and abandoned preparation', () => {
    expect(retryAction({ status: 'queued', attempts: 0, nextActionAtMs: 100 }, 99)).toBe('leave');
    expect(retryAction({ status: 'queued', attempts: 0, nextActionAtMs: 100 }, 100)).toBe('requeue');
    expect(retryAction({ status: 'queued', dispatchRetries: 5 }, 100)).toBe('give-up');
    expect(retryAction({ status: 'preparing', nextActionAtMs: 100 }, 100)).toBe('give-up');
    expect(retryAction({ status: 'failed', recoveryDeadlineMs: 100 }, 100)).toBe('give-up');
  });

  it('leaves a finished job alone', () => {
    expect(retryAction({ status: 'done', attempts: 1 }, 0)).toBe('leave');
  });
});

describe('runJudgeJob', () => {
  const report = () => vi.fn(async (o: any) => o.eventId as string);
  const deps = (over: Partial<JudgeWorkerDeps> = {}): JudgeWorkerDeps => ({
    judge: async () => ({ client: scoring(7.5), report: report() }), images: async () => [IMAGE],
    passMark: async () => 7, score: scoreJudgeJob, ...over,
  });

  it('shows the judge the stored image and commits the verdict', async () => {
    const client = scoring(7.5);
    const r = report();
    const out = await runJudgeJob(JOB, 'job-1', deps({ judge: async () => ({ client, report: r }) }));
    expect(out).toEqual({ verdictEventId: 'evt-verdict', score: 7.5 });
    expect(client.messages.create.mock.calls[0][0].messages[0].content[0]).toEqual(IMAGE);
    expect(r).toHaveBeenCalledTimes(1);
  });

  it('never calls the judge when the image is gone: the job retries instead', async () => {
    const judge = vi.fn();
    await expect(runJudgeJob(JOB, 'job-1', deps({ judge, images: async () => { throw new Error('judge image 0 incomplete'); } }))).rejects.toThrow('incomplete');
    expect(judge).not.toHaveBeenCalled();
  });

  it('throws, so the job retries, when the judge returns no score', async () => {
    const client = { messages: { create: async () => ({ content: [{ type: 'text', text: 'no call' }], model: 'm' }) } };
    await expect(scoreJudgeJob(JOB, client, [IMAGE], 7)).rejects.toThrow('no tool_use');
  });
});

describe('a verdict leaves on both channels (2026-12-03)', () => {
  const lensClientWith = (create: any, order: string[] = []) => ({
    messages: { create }, shutdown: vi.fn(async () => { order.push('shutdown'); }),
  });
  const answered = (order: string[]) => async () => ({
    result: { result: { ok: true, content: [], tokens: { input: 1, output: 1 } } },
    reportOutcome: async () => { order.push('report'); return 'evt-v'; },
  });
  const ask = { system: 's', messages: [{ role: 'user', content: 'u' }] };

  it('flushes the client after the verdict is reported', async () => {
    const order: string[] = [];
    const j = await mediatedJudge(JOB, undefined, lensClientWith(answered(order), order));
    await j.client.messages.create(ask);
    expect(await j.report({})).toBe('evt-v');
    expect(order).toEqual(['report', 'shutdown']);
  });

  it('flushes before rethrowing when the judge call fails or the lens answers not ok, so the sweep retries a clean job', async () => {
    const thrown = lensClientWith(async () => { throw new Error('503'); });
    await expect((await mediatedJudge(JOB, undefined, thrown)).client.messages.create(ask)).rejects.toThrow('503');
    expect(thrown.shutdown).toHaveBeenCalledTimes(1);
    const notOk = lensClientWith(async () => ({ result: { result: { ok: false, error: { type: 'vendor-error' } } } }));
    await expect((await mediatedJudge(JOB, undefined, notOk)).client.messages.create(ask)).rejects.toThrow('lens call not ok');
    expect(notOk.shutdown).toHaveBeenCalledTimes(1);
  });

  it('closes the client when scoring fails, before the job throws', async () => {
    const close = vi.fn(async () => undefined);
    const report = vi.fn();
    const noScore = { messages: { create: async () => ({ content: [{ type: 'text', text: 'no call' }], model: 'm' }) } };
    await expect(runJudgeJob(JOB, 'job-1', {
      judge: async () => ({ client: noScore, report, close }), images: async () => [IMAGE], passMark: async () => 7, score: scoreJudgeJob,
    })).rejects.toThrow('no tool_use');
    expect(close).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });
});
