import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { judgeLinkedVerdictDimensionId, newEventId } from '@holonograph/types-public';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/platform/lens-types', async () => {
  const types = await import('@holonograph/types-public');
  return { loadLensTypes: async () => types };
});

import { FakeLens, dimensionOf, lensDeps, text, toolCall } from './helpers/fake-lens';
import { pmContract, publishedContractFetch, surfaceOf } from './helpers/contract';
import { lensCall, openLensClient } from '../src/platform/lens-call';
import { contractPassMarks, judgeOn, runJudgeJob, scoreJudgeJob } from '../src/judges/worker';
import type { JudgeJob, JudgeJobInput } from '../src/judges/job';
import { JUDGE_MODEL_ANTHROPIC, fullRubricHash } from '../src/judges/quality';
import { DRAFT_VOICE_QUALITY_RUBRIC, PM_CLASSIFIER_QUALITY_RUBRIC, PM_DASHBOARD_QUALITY_RUBRIC, PM_GCHAT_QUALITY_RUBRIC, SCHEDULING_FACETS, SPAM_FILTER_QUALITY_RUBRIC } from '../src/judges/rubrics';

const SERVED = 'claude-haiku-5-5-20261001';
const RATIONALE = 'Scored against the rubric anchors.';

async function owedJob(lens: FakeLens, surfaceId: string, req: Record<string, unknown>): Promise<{ job: JudgeJob; subject: any }> {
  const deps = lensDeps(lens);
  await lensCall(surfaceId, { system: 'PRODUCER SYSTEM', user: 'PRODUCER INPUT', model: 'claude-haiku-5-5', correlationId: 'corr-1', runMode: 'production', ...req } as any, deps);
  expect(deps.enqueueJudge).toHaveBeenCalledTimes(1);
  const input = deps.enqueueJudge.mock.calls[0][0] as JudgeJobInput;
  return { job: { ...JSON.parse(JSON.stringify(input)), verdictEventId: newEventId(), status: 'running', attempts: 1 }, subject: lens.events.at(-1) };
}

const onLens = (lens: FakeLens) => ({
  passMarks: (j: JudgeJob) => contractPassMarks(j),
  judge: async (j: JudgeJob) => judgeOn(await openLensClient(lens.module, { runMode: j.runMode, correlationId: j.correlationId, model: JUDGE_MODEL_ANTHROPIC }, async () => 'lens-v-1'), j),
  score: scoreJudgeJob,
});

const scoreCall = (toolName: string, input: Record<string, unknown>) => ({ ...toolCall(toolName, input), servedModel: SERVED });

let lens: FakeLens;
beforeEach(() => {
  process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
  lens = new FakeLens();
  vi.stubGlobal('fetch', vi.fn(publishedContractFetch().fetch));
});
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; vi.unstubAllGlobals(); });

const SINGLE_SCORE_JUDGES = [
  {
    name: 'classifier', surfaceId: 'pm.classifier-v1', intent: 'classify', producer: text('{"action":"create"}'), substrate: {},
    judgeSurfaceId: 'pm.classifier.quality-v1', dimension: 'classification_quality_judged', tool: 'report_classification_quality',
    rubric: PM_CLASSIFIER_QUALITY_RUBRIC, contextScope: 'full_generating_prompt', groundingCaps: '24000',
  },
  {
    name: 'draft', surfaceId: 'pm.draft-voice-v1', intent: 'draft-voice', producer: text('Hi, the page is live.'), substrate: { 'draft.ticket_status_at_call_time': 'deployed' },
    judgeSurfaceId: 'pm.draft-voice.quality-v1', dimension: 'draft_quality_judged', tool: 'report_quality',
    rubric: DRAFT_VOICE_QUALITY_RUBRIC, contextScope: 'rubric_actual_expected', groundingCaps: undefined,
  },
  {
    name: 'spam', surfaceId: 'pm.spam-filter-v1', intent: 'spam-filter', producer: toolCall('report_spam_classification', { category: 'unsure', reasoning: 'r' }), substrate: { 'spam.kind': 'inbound-triage' },
    judgeSurfaceId: 'pm.spam-filter.quality-v1', dimension: 'spam_quality_judged', tool: 'report_quality',
    rubric: SPAM_FILTER_QUALITY_RUBRIC, contextScope: 'full_generating_prompt', groundingCaps: undefined,
  },
  {
    name: 'dashboard chat', surfaceId: 'pm.dashboard-chat-v1', intent: 'pm-dashboard-chat', producer: text('Three tickets are open.'), substrate: {},
    judgeSurfaceId: 'pm.dashboard-chat.quality-v1', dimension: 'chat_quality_judged', tool: 'report_chat_quality',
    rubric: PM_DASHBOARD_QUALITY_RUBRIC, contextScope: 'full_generating_prompt', groundingCaps: '200000',
  },
];

describe.each(SINGLE_SCORE_JUDGES)('the $name verdict', (c) => {
  const run = async (score: number) => {
    lens.reply(c.producer, scoreCall(c.tool, { score, rationale: RATIONALE }));
    const { job, subject } = await owedJob(lens, c.surfaceId, { intent: c.intent, substrate: c.substrate, pinModel: true });
    const out = await runJudgeJob(job, onLens(lens));
    return { job, subject, out, verdict: lens.events.at(-1), dim: dimensionOf(lens.events.at(-1), c.dimension) };
  };

  it('lands on the judge\'s own surface under the id minted at enqueue, tied to the subject\'s trace', async () => {
    const { job, subject, out, verdict } = await run(8);
    expect(verdict.surfaceId).toBe(c.judgeSurfaceId);
    expect(verdict.eventId).toBe(job.verdictEventId);
    expect(out).toEqual({ verdictEventId: job.verdictEventId, score: 8 });
    expect(verdict.correlationId).toBe(subject.correlationId);
  });

  it('keeps the score, its reading and the rationale', async () => {
    const { dim } = await run(8.25);
    expect(dim).toMatchObject({ score: 8.25, actual: '8.25', passed: true, rationale: RATIONALE });
  });

  it('passes at the contract\'s threshold for the dimension, and fails under it', async () => {
    const mark = surfaceOf(c.surfaceId).dimensions.find((d) => d.id === c.dimension)?.passThreshold;
    expect(mark).toBe(7);
    expect((await run(6.5)).dim).toMatchObject({ passed: false, score: 6.5, expected: ">=7 (the contract's pass threshold)" });
    expect((await run(7)).dim.passed).toBe(true);
  });

  it('throws before the judge call, and lands no verdict, when the contract declares no threshold', async () => {
    lens.reply(c.producer);
    const { job } = await owedJob(lens, c.surfaceId, { intent: c.intent, substrate: c.substrate, pinModel: true });
    const asked = lens.requests.length;
    const landed = lens.events.length;
    const bare = { surfaces: pmContract().surfaces.map((s) => ({ ...s, dimensions: s.dimensions.map(({ passThreshold: _t, ...d }) => d) })) };
    vi.stubGlobal('fetch', vi.fn(publishedContractFetch(bare).fetch));
    await expect(runJudgeJob(job, onLens(lens))).rejects.toThrow(`${c.surfaceId} ${c.dimension} declares no pass threshold`);
    expect(lens.requests).toHaveLength(asked);
    expect(lens.events).toHaveLength(landed);
  });

  it('keeps the judge\'s identity: the rubric it was really sent, the model that really served it', async () => {
    const { dim } = await run(8);
    const sent = lens.requests.at(-1);
    expect(dim.judge.rubricHash).toBe(fullRubricHash(c.rubric));
    expect(dim.judge.rubricHash).toBe(fullRubricHash(sent.systemOverride));
    expect(dim.judge.model).toBe(SERVED);
    expect(dim.judge.contextScope).toBe(c.contextScope);
    expect(dim.judge.groundingCaps).toBe(c.groundingCaps);
  });

  it('carries the link tags the lens resolver reads, to the right subject and dimension', async () => {
    const { subject, verdict } = await run(8);
    expect(verdict.surface.cohortTags).toContain(`judge.subject-event=${subject.eventId}`);
    const linked = verdict.surface.cohortTags.map(judgeLinkedVerdictDimensionId).filter(Boolean);
    expect(linked).toEqual([c.dimension]);
  });

  it('scores a dimension the contract declares on both sides of the link', async () => {
    const subjectDim = surfaceOf(c.surfaceId).dimensions.find((d) => d.id === c.dimension);
    expect(subjectDim?.judgeSurfaceId).toBe(c.judgeSurfaceId);
    expect(surfaceOf(c.judgeSurfaceId).dimensions.map((d) => d.id)).toContain(c.dimension);
    expect(surfaceOf(c.judgeSurfaceId).role).toBe('judge');
  });

  it('clamps an out-of-range score on the way to the event', async () => {
    expect((await run(14)).dim).toMatchObject({ score: 10, actual: '10.00' });
  });
});

describe('what each judge sees and how it is served', () => {
  it('the classifier judge reads the producer\'s prompt and output, and leaves its model to the contract', async () => {
    lens.reply(text('{"action":"monitor"}'), scoreCall('report_classification_quality', { score: 6, rationale: RATIONALE }));
    const { job } = await owedJob(lens, 'pm.classifier-v1', { intent: 'classify', pinModel: true });
    await runJudgeJob(job, onLens(lens));
    const sent = lens.requests.at(-1);
    expect(sent).toMatchObject({ surfaceId: 'pm.classifier.quality-v1', toolChoice: { type: 'tool', name: 'report_classification_quality' } });
    expect(sent.lightSourceIdOverride).toBeUndefined();
    const input = sent.messages[0].content[0].text;
    expect(input).toContain('PRODUCER SYSTEM');
    expect(input).toContain('PRODUCER INPUT');
    expect(input).toContain('{"action":"monitor"}');
  });

  it('a Claude judge is left to its routing', async () => {
    lens.reply(text('a draft'), scoreCall('report_quality', { score: 6, rationale: RATIONALE }));
    const { job } = await owedJob(lens, 'pm.draft-voice-v1', { intent: 'draft-voice', substrate: { 'draft.ticket_status_at_call_time': 'validate' } });
    await runJudgeJob(job, onLens(lens));
    expect(lens.requests.at(-1)).not.toHaveProperty('lightSourceIdOverride');
    expect(lens.requests.at(-1).messages[0].content[0].text).toBe('TICKET STATUS: validate\n\nDRAFT:\na draft');
  });

  it('a judge reads the caller\'s prompt, not the compat instruction lensCall added', async () => {
    const tool = { name: 'report_scheduling_decision', description: 'd', input_schema: { type: 'object', properties: {}, required: [] } };
    lens.reply(toolCall('report_scheduling_decision', { intent: 'hold' }));
    const facets = Object.fromEntries(SCHEDULING_FACETS.flatMap((f) => [[`${f.id}_score`, 7], [`${f.id}_rationale`, 'r']]));
    lens.reply(scoreCall('report_facet_quality', facets));
    const { job } = await owedJob(lens, 'pm.scheduling-v1', { intent: 'scheduling', model: 'claude-sonnet-5-5', tools: [tool], toolChoice: { type: 'tool', name: tool.name } });
    expect(job.surfaceSystem).toBe('PRODUCER SYSTEM');
    await runJudgeJob(job, onLens(lens));
    expect(lens.requests.at(-1).messages[0].content[0].text).not.toContain('Respond ONLY');
  });

  it('the grounding facts lead what the chat judge reads', async () => {
    lens.reply(text('Booked for Tuesday.'), scoreCall('report_chat_quality', { score: 8, rationale: RATIONALE, assertions: [] }));
    const { job } = await owedJob(lens, 'pm.gchat-chat-v1', { intent: 'gchat', substrate: { 'grounding.slot': 'tue-10' } });
    await runJudgeJob(job, onLens(lens));
    const input = lens.requests.at(-1).messages[0].content[0].text;
    expect(input.startsWith('[GROUNDING FACTS')).toBe(true);
    expect(input).toContain('slot: tue-10');
  });
});

it('the chat judge is sent room to think', async () => {
  lens.reply(text('Settled.'), scoreCall('report_chat_quality', { score: 8, rationale: RATIONALE, assertions: [] }));
  const { job } = await owedJob(lens, 'pm.gchat-chat-v1', { intent: 'gchat' });
  await runJudgeJob(job, onLens(lens));
  expect(lens.requests.at(-1)).toMatchObject({ toolChoice: { type: 'auto' }, vendorOptions: { thinking: { type: 'adaptive' } } });
});

describe('the gchat verdict and its claim', () => {
  const verdictFor = async (input: Record<string, unknown>) => {
    lens.reply(text('Booked for Tuesday.'), scoreCall('report_chat_quality', { score: 3, rationale: RATIONALE, ...input }));
    const { job } = await owedJob(lens, 'pm.gchat-chat-v1', { intent: 'gchat' });
    await runJudgeJob(job, onLens(lens));
    return dimensionOf(lens.events.at(-1), 'chat_quality_judged');
  };

  it('asks for the claim and hashes the rubric it really sent, claim instructions included', async () => {
    const dim = await verdictFor({ assertions: [] });
    const sent = lens.requests.at(-1);
    expect(sent.tools[0].input_schema.required).toContain('assertions');
    expect(sent.systemOverride.startsWith(PM_GCHAT_QUALITY_RUBRIC)).toBe(true);
    expect(sent.systemOverride.length).toBeGreaterThan(PM_GCHAT_QUALITY_RUBRIC.length);
    expect(dim.judge.rubricHash).toBe(fullRubricHash(sent.systemOverride));
  });

  it('lands a valid claim on the verdict, whole', async () => {
    const assertions = [{ kind: 'tool-not-invoked', tool: 'create_calendar_event' }];
    const dim = await verdictFor({ assertions });
    expect(dim.claim).toEqual({ status: 'emitted', assertions });
    expect(dim).toMatchObject({ score: 3, rationale: RATIONALE });
  });

  it('marks a claim the schema refuses as malformed, and keeps the score', async () => {
    const dim = await verdictFor({ assertions: [{ kind: 'made-up' }] });
    expect(dim.claim).toMatchObject({ status: 'malformed', reflectionAttempted: false });
    expect(dim.claim.raw).toContain('made-up');
    expect(dim.score).toBe(3);
  });

  it('marks an absent claim as malformed, the judge-malfunction marker', async () => {
    expect((await verdictFor({})).claim).toMatchObject({ status: 'malformed', raw: expect.stringContaining('absent') });
  });
});

describe('the scheduling facet bundle', () => {
  const allFacets = Object.fromEntries(SCHEDULING_FACETS.flatMap((f, i) => [[`${f.id}_score`, 2 + i * 3], [`${f.id}_rationale`, `why ${f.id}`]]));
  const owe = async (reply: Record<string, unknown>) => {
    lens.reply(toolCall('report_scheduling_decision', { intent: 'hold' }), scoreCall('report_facet_quality', reply));
    return owedJob(lens, 'pm.scheduling-v1', { intent: 'scheduling', model: 'claude-sonnet-5' });
  };

  it('keeps each facet\'s own score and rationale, links each, and passes each at its contract threshold', async () => {
    const { job, subject } = await owe(allFacets);
    const out = await runJudgeJob(job, onLens(lens));
    const verdict = lens.events.at(-1);
    expect(verdict.surfaceId).toBe('pm.scheduling.facets-v1');
    expect(verdict.surface.cohortTags).toContain(`judge.subject-event=${subject.eventId}`);
    expect(verdict.surface.cohortTags.map(judgeLinkedVerdictDimensionId).filter(Boolean)).toEqual(SCHEDULING_FACETS.map((f) => f.id));
    SCHEDULING_FACETS.forEach((f, i) => {
      const mark = surfaceOf('pm.scheduling-v1').dimensions.find((d) => d.id === f.id)?.passThreshold;
      expect(mark).toBe(7);
      expect(dimensionOf(verdict, f.id)).toMatchObject({
        score: 2 + i * 3, rationale: `why ${f.id}`, passed: 2 + i * 3 >= 7, expected: ">=7 (the contract's pass threshold)",
        judge: { rubricSource: 'facet', rubricFacet: f.id, model: SERVED, rubricHash: fullRubricHash(lens.requests.at(-1).systemOverride), contextScope: 'full_generating_prompt', groundingCaps: '24000' },
      });
    });
    expect(out.score).toBe(5);
  });

  it('links only the facets the judge scored, and defaults none', async () => {
    const { [`${SCHEDULING_FACETS[0].id}_score`]: _dropped, ...partial } = allFacets;
    const { job } = await owe(partial);
    await runJudgeJob(job, onLens(lens));
    const verdict = lens.events.at(-1);
    expect(dimensionOf(verdict, SCHEDULING_FACETS[0].id)).toBeUndefined();
    expect(verdict.surface.cohortTags).not.toContain(`judge.verdict-linked=${SCHEDULING_FACETS[0].id}`);
    expect(dimensionOf(verdict, SCHEDULING_FACETS[1].id)).toBeDefined();
  });

  it('commits nothing when no facet scored, so the job retries', async () => {
    const { job } = await owe({ note: 'none' });
    const landed = lens.events.length;
    await expect(runJudgeJob(job, onLens(lens))).rejects.toThrow('no numeric facet scores');
    expect(lens.events).toHaveLength(landed);
  });
});

describe('a verdict that can\'t be had', () => {
  const classifierJob = async () => {
    lens.reply(text('{"action":"create"}'));
    return (await owedJob(lens, 'pm.classifier-v1', { intent: 'classify', pinModel: true })).job;
  };

  it.each([
    ['the lens says not ok', { ok: false as const, error: { type: 'vendor-error', message: 'xai overloaded', retryable: true } }, 'judge call not ok'],
    ['the judge answers in prose', text('It looks fine to me.'), 'no tool_use or missing score'],
    ['the tool call has no score', scoreCall('report_classification_quality', { rationale: 'no score' }), 'missing score'],
    ['the score is a string', scoreCall('report_classification_quality', { score: '8', rationale: 'r' }), 'missing score'],
    ['the lens refuses the request', { http: 500, error: 'lens down' }, 'lens down'],
    ['the lens is unreachable', { network: 'ECONNRESET' }, 'ECONNRESET'],
  ])('throws when %s, and writes no verdict', async (_n, reply, message) => {
    const job = await classifierJob();
    const landed = lens.events.length;
    lens.reply(reply as any);
    await expect(runJudgeJob(job, onLens(lens))).rejects.toThrow(message);
    const after = lens.events.slice(landed);
    expect(after.filter((e) => e.eventId === job.verdictEventId)).toEqual([]);
    expect(after.every((e) => e.substrate.provenance === 'dispatch-failure')).toBe(true);
    expect(after).toHaveLength('http' in (reply as object) || 'network' in (reply as object) ? 1 : 0);
  });

  it('throws when the verdict can\'t be committed, and a retry lands that one event', async () => {
    const job = await classifierJob();
    lens.rejectEvents = true;
    lens.reply(scoreCall('report_classification_quality', { score: 7, rationale: RATIONALE }));
    await expect(runJudgeJob(job, onLens(lens))).rejects.toThrow('event store down');
    lens.rejectEvents = false;
    lens.reply(scoreCall('report_classification_quality', { score: 7, rationale: RATIONALE }));
    const retried = await runJudgeJob({ ...job, attempts: 2 }, onLens(lens));
    expect(retried.verdictEventId).toBe(job.verdictEventId);
    expect(lens.events.filter((e) => e.eventId === job.verdictEventId)).toHaveLength(1);
  });

  it('refuses a job kind it has no runner for, rather than losing it quietly', async () => {
    const job = await classifierJob();
    await expect(runJudgeJob({ ...job, kind: 'focused' as any }, onLens(lens))).rejects.toThrow('no runner for judge kind');
  });
});
