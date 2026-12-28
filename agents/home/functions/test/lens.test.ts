// The whole model path on a fake wire, through the real @holonograph/client: a judged call, its pending verdict, and the
// verdict linked back. RupertHome has no surface yet, so these use a made-up one, home.sample-v1.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { planJudges } from '../src/judges/plan';
import { contractPassMark, retryAction, type JudgeJob, type JudgeJobInput } from '../src/judges/job';
import { judgeRubric } from '../src/judges/rubric';
import { runJudgeJob } from '../src/judges/worker';
import { lensCall, openLensClient, probeLens, readActiveSurfaceContract, toolResult, type LensCallDeps } from '../src/platform/lens-call';
import { strictTool, strictToolProblems } from '../src/platform/strict-tools';
import { fakeLens, httpFailure, lensClient, lensTypes, toolReply, type FakeLens } from './helpers/fake-lens';

const JUDGE = judgeRubric({ judgeSurfaceId: 'home.sample.quality-v1', judges: 'home.sample-v1', dimensionId: 'sample_quality', text: 'Score it.' });
const TOOL = strictTool({ name: 'report', input_schema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] } });
const REQ = {
  intent: 'home-sample', system: 'You report.', messages: [{ role: 'user' as const, content: 'hello' }], model: 'claude-haiku-5-5',
  tools: [TOOL], toolChoice: { type: 'tool' as const, name: 'report' }, substrate: { 'grounding.n': 3, 'cohort.kind': 'demo' },
};

let lens: FakeLens;
let queued: JudgeJobInput[];
let deps: LensCallDeps;
beforeEach(() => {
  process.env.HOLONOGRAPH_AGENT_TOKEN = 'test-token';
  lens = fakeLens();
  queued = [];
  deps = { loadClient: async () => lensClient, loadTypes: async () => lensTypes, activeLensVersion: async () => 'lv-1', plan: planJudges, enqueueJudge: async (j) => { queued.push(j); } };
});

describe('lensCall', () => {
  it('names our surface, stamps who called, and owes one verdict', async () => {
    lens.reply(toolReply('report', { n: 3 }));
    const r = await lensCall('home.sample-v1', { ...REQ, rubrics: [JUDGE], outputTool: 'report' }, deps);
    expect(toolResult(r, 'report')).toEqual({ n: 3 });
    expect(lens.dispatches[0]).toMatchObject({ surfaceId: 'home.sample-v1', tools: [{ strict: true }] });
    const event = JSON.stringify(lens.events[0]);
    for (const s of ['judge.pending=sample_quality', 'swarm.origin=home', 'kind=demo', 'prompt_versions.sample_quality']) expect(event).toContain(s);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ judgeSurfaceId: 'home.sample.quality-v1', subjectSurfaceId: 'home.sample-v1', output: '{"n":3}', subjectEventId: r.eventId });
    expect(queued[0]!.groundingFacts).toContain('n: 3');
  });

  it('owes nothing without rubrics, or when the judged tool was not called', async () => {
    lens.reply(toolReply('report', { n: 3 }), toolReply('other', {}));
    await lensCall('home.sample-v1', REQ, deps);
    await lensCall('home.sample-v1', { ...REQ, rubrics: [JUDGE], outputTool: 'report' }, deps);
    expect(queued).toEqual([]);
  });

  it('throws when the lens cannot answer: there is no other way to a model', async () => {
    lens.reply(httpFailure(404, 'NO_ROUTING'));
    await expect(lensCall('home.sample-v1', REQ, deps)).rejects.toThrow();
    expect(lens.dispatches).toHaveLength(1);
  });

  it("refuses another surface's judge, and a judged image, before any call", async () => {
    await expect(lensCall('home.other-v1', { ...REQ, rubrics: [JUDGE] }, deps)).rejects.toThrow(/judges home\.sample-v1/);
    const image = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'AAAA' } };
    await expect(lensCall('home.sample-v1', { ...REQ, messages: [{ role: 'user', content: [image] }], rubrics: [JUDGE] }, deps)).rejects.toThrow(/image evidence/);
    expect(lens.dispatches).toHaveLength(0);
  });

  it('probes without a model call and never throws', async () => {
    expect(await probeLens()).toEqual({ ok: true, detail: 'contract lv-1' });
    lens.failContractRead();
    expect((await probeLens()).ok).toBe(false);
    delete process.env.HOLONOGRAPH_AGENT_TOKEN;
    expect((await probeLens()).detail).toMatch(/not bound/);
  });
});

describe('the judge', () => {
  const job: JudgeJob = {
    judgeSurfaceId: JUDGE.judgeSurfaceId, dimensionIds: ['sample_quality'], rubric: JUDGE.text, rubricFile: JUDGE.file,
    subjectEventId: '018f0000-0000-7000-8000-000000000001', subjectSurfaceId: 'home.sample-v1', correlationId: 'c1', runMode: 'production',
    surfaceSystem: 's', surfaceInput: 'i', output: 'o', groundingFacts: '', verdictEventId: '', status: 'running', attempts: 1,
  };
  // As live, but with the client imported here: the live module is loaded by a dynamic import Vitest can't run.
  const worker = {
    open: (j: JudgeJob) => openLensClient(lensClient, { runMode: j.runMode, correlationId: j.correlationId, model: 'claude-haiku-5-5' }, undefined, null),
    passMark: async (j: JudgeJob) => contractPassMark(await readActiveSurfaceContract(j.runMode), j.subjectSurfaceId, j.dimensionIds[0]!),
  };
  beforeEach(() => { job.verdictEventId = (lensTypes as any).newEventId(); });

  it("passes at the contract's mark and links its verdict to the subject", async () => {
    lens.setPassMark(8);
    lens.reply(toolReply('report_quality', { score: 7.5, rationale: 'close' }));
    expect(await runJudgeJob(job, worker)).toEqual({ verdictEventId: job.verdictEventId, score: 7.5 });
    expect(lens.dispatches[0]).toMatchObject({ surfaceId: 'home.sample.quality-v1', systemOverride: 'Score it.' });
    const event = JSON.stringify(lens.events[0]);
    for (const s of [`judge.subject-event=${job.subjectEventId}`, 'judge.verdict-linked=sample_quality', '"passed":false', JUDGE.file]) expect(event).toContain(s);
  });

  it('lets the judge think before it scores: it is asked for its tool, never made to call it', async () => {
    lens.setPassMark(7);
    lens.reply(toolReply('report_quality', { rationale: 'ok', score: 8 }));
    await runJudgeJob(job, worker);
    expect(lens.dispatches[0]).toMatchObject({ toolChoice: { type: 'auto' }, vendorOptions: { thinking: { type: 'adaptive' } } });
  });

  it("says when the judge's model refused, and why", async () => {
    lens.setPassMark(7);
    lens.reply(toolReply('report_quality', {}, { stopReason: 'refusal', rawResponse: { stop_details: { category: 'reasoning_extraction' } } }));
    await expect(runJudgeJob(job, worker)).rejects.toThrow('refused: reasoning_extraction');
  });

  it('spends no model call when the contract declares no mark', async () => {
    lens.setPassMark(undefined);
    await expect(runJudgeJob(job, worker)).rejects.toThrow(/no pass threshold/);
    expect(lens.dispatches).toHaveLength(0);
  });

  it('fails when the lens did not store the verdict, so the sweep retries', async () => {
    lens.reply(toolReply('report_quality', { score: 9, rationale: 'ok' }));
    lens.refuseEvents();
    await expect(runJudgeJob(job, worker)).rejects.toThrow(/refused|invalid_event/);
    expect(lens.dispatches).toHaveLength(1);
  });

  it('retries what can still succeed and leaves the rest', () => {
    const at = (s: Parameters<typeof retryAction>[0]) => retryAction(s, 1_000_000, 5, 1000);
    expect(at({ status: 'running', attempts: 1, leaseUntilMs: 2_000_000 })).toBe('leave');
    expect(at({ status: 'running', attempts: 1, leaseUntilMs: 0 })).toBe('requeue');
    expect(at({ status: 'running', attempts: 5, leaseUntilMs: 0 })).toBe('give-up');
    expect(at({ status: 'failed', attempts: 4 })).toBe('requeue');
    expect(at({ status: 'failed', attempts: 5 })).toBe('give-up');
    expect(at({ status: 'gave-up', attempts: 5 })).toBe('leave');
    expect(at({ status: 'queued', queuedAtMs: 999_900 })).toBe('leave');
    expect(at({ status: 'queued', queuedAtMs: 0 })).toBe('requeue');
    expect(at({ status: 'done' })).toBe('leave');
  });
});

describe('our own tools', () => {
  it('are strict', async () => {
    const { QUALITY_JUDGE_TOOL } = await import('../src/judges/quality');
    expect(strictToolProblems(QUALITY_JUDGE_TOOL)).toEqual([]);
    // The score comes last, and nothing asks for the model's reasoning, which Claude refuses.
    expect(Object.keys(QUALITY_JUDGE_TOOL.input_schema.properties)).toEqual(['rationale', 'score']);
    expect(vi.isMockFunction(fetch)).toBe(true);
  });
});
