import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../src/platform/lens-types', async () => {
  const types = await import('@holonograph/types-public');
  return { loadLensTypes: async () => types };
});

import { facetOutcome, judgeJobId, passMarksFor, retryAction, shouldDispatchJudge, verdictOutcome, verdictTags, type JudgeJob, type PassMarks } from '../src/judges/job';
import { JUDGE_MAX_ATTEMPTS } from '../src/judges/queue';
import { contractPassMarks, judgeOn, runJudgeJob, scoreJudgeJob } from '../src/judges/worker';
import { readPublishedContract } from '../src/platform/lens-call';
import { type FacetResult } from '../src/judges/registry';
import type { JudgeResult } from '../src/judges/quality';
import { DRAFT_VOICE_QUALITY_RUBRIC, PM_CLASSIFIER_QUALITY_RUBRIC, SCHEDULING_FACETS, SPAM_FILTER_QUALITY_RUBRIC } from '../src/judges/rubrics';
import { PUBLISHED_VERSION, pmContract, publishedContractFetch } from './helpers/contract';

const JOB: JudgeJob = {
  subjectEventId: 'evt-subject', subjectSurfaceId: 'pm.classifier-v1', judgeSurfaceId: 'pm.classifier.quality-v1',
  kind: 'classifier', dimensionIds: ['classification_quality_judged'], correlationId: 'c1', runMode: 'production', surfaceSystem: 'S',
  surfaceInput: 'I', output: 'O', groundingFacts: '', verdictEventId: 'evt-verdict', status: 'running', attempts: 1,
};
const SCORED: JudgeResult = { ok: true, score: 7.5, rationale: 'fine', latencyMs: 1, servedModel: 'grok-4.3', rubricHash: 'h', contextScope: 'full_generating_prompt', groundingCaps: '24000' };
const MARKS: PassMarks = Object.fromEntries(
  ['classification_quality_judged', 'draft_quality_judged', 'spam_quality_judged', 'chat_quality_judged', ...SCHEDULING_FACETS.map((f) => f.id)].map((id) => [id, 7]),
);
const contractWith = (surfaceId: string, dimensions: Array<{ id: string; passThreshold?: number }>) => ({ versionId: 'v', surfaces: [{ id: surfaceId, dimensions }] });

const answering = (input: Record<string, unknown>) => {
  const calls: any[] = [];
  return {
    calls,
    client: {
      messages: {
        create: async (p: any) => {
          calls.push(p);
          return { content: [{ type: 'tool_use', name: p.tool_choice?.name, input }], usage: {}, model: 'served-model' };
        },
      },
    },
  };
};

describe('verdict shapes', () => {
  it('carries the subject dimension, the link tags and the id minted at enqueue', () => {
    const o = verdictOutcome(JOB, SCORED, MARKS);
    expect(o.eventId).toBe('evt-verdict');
    expect(o.cohortTags).toEqual(['judge.subject-event=evt-subject', 'judge.verdict-linked=classification_quality_judged']);
    expect(o.dimensions[0]).toMatchObject({
      dimensionId: 'classification_quality_judged', passed: true, score: 7.5, actual: '7.50', rationale: 'fine', expected: ">=7 (the contract's pass threshold)",
      judge: { rubricHash: 'h', contextScope: 'full_generating_prompt', model: 'grok-4.3', groundingCaps: '24000' },
    });
  });

  it('passes at the contract\'s mark, never PM\'s old 5', () => {
    expect(verdictOutcome(JOB, { ...SCORED, score: 7 }, MARKS).dimensions[0].passed).toBe(true);
    expect(verdictOutcome(JOB, { ...SCORED, score: 6.5 }, MARKS).dimensions[0].passed).toBe(false);
    expect(verdictOutcome(JOB, { ...SCORED, score: 5 }, MARKS).dimensions[0].passed).toBe(false);
    const at4 = verdictOutcome(JOB, { ...SCORED, score: 4.5 }, { classification_quality_judged: 4 }).dimensions[0];
    expect(at4).toMatchObject({ passed: true, expected: ">=4 (the contract's pass threshold)" });
  });

  it('refuses to shape a verdict for a dimension it has no mark for', () => {
    expect(() => verdictOutcome(JOB, SCORED, {})).toThrow('no pass threshold for classification_quality_judged');
  });

  it('carries the claim when the judge made one', () => {
    const claim = { status: 'emitted', assertions: [{ kind: 'tool-not-invoked', tool: 'create_calendar_event' }] } as const;
    expect(verdictOutcome(JOB, { ...SCORED, claim }, MARKS).dimensions[0].claim).toEqual(claim);
  });

  it('each facet passes at its own dimension\'s mark, and links every dimension that scored', () => {
    const results: FacetResult[] = [
      { dimensionId: 'sched_accuracy_judged', score: 2, rationale: 'r', rubricHash: 'h', contextScope: 'full_generating_prompt', servedModel: 'm', groundingCaps: '24000' },
      { dimensionId: 'sched_quality_judged', score: 9, rubricHash: 'h', contextScope: 'full_generating_prompt', servedModel: 'm', groundingCaps: '24000' },
    ];
    const o = facetOutcome({ ...JOB, kind: 'facets', dimensionIds: SCHEDULING_FACETS.map((f) => f.id) }, results, MARKS);
    expect(o.dimensions.map((d) => d.passed)).toEqual([false, true]);
    expect(o.dimensions[0].expected).toBe(">=7 (the contract's pass threshold)");
    expect(o.dimensions[0].judge).toEqual({ rubricHash: 'h', contextScope: 'full_generating_prompt', groundingCaps: '24000', rubricSource: 'facet', rubricFacet: 'sched_accuracy_judged', model: 'm' });
    expect(o.cohortTags).toEqual(['judge.subject-event=evt-subject', 'judge.verdict-linked=sched_accuracy_judged', 'judge.verdict-linked=sched_quality_judged']);
  });
});

describe('pass marks from the published contract', () => {
  it('reads each dimension\'s threshold off the subject surface', () => {
    const contract = contractWith('pm.classifier-v1', [{ id: 'classification_quality_judged', passThreshold: 7 }, { id: 'mediation_completed' }]);
    expect(passMarksFor(contract, JOB)).toEqual({ classification_quality_judged: 7 });
    const facets = { ...JOB, subjectSurfaceId: 'pm.scheduling-v1', dimensionIds: SCHEDULING_FACETS.map((f) => f.id) };
    expect(passMarksFor(contractWith('pm.scheduling-v1', SCHEDULING_FACETS.map((f, i) => ({ id: f.id, passThreshold: 6 + i }))), facets))
      .toEqual(Object.fromEntries(SCHEDULING_FACETS.map((f, i) => [f.id, 6 + i])));
  });

  it('throws on a dimension that declares no threshold: there is no fallback number', () => {
    expect(() => passMarksFor(contractWith('pm.classifier-v1', [{ id: 'classification_quality_judged' }]), JOB))
      .toThrow('pm.classifier-v1 classification_quality_judged declares no pass threshold in the contract');
    const facets = { ...JOB, subjectSurfaceId: 'pm.scheduling-v1', dimensionIds: SCHEDULING_FACETS.map((f) => f.id) };
    const oneMissing = SCHEDULING_FACETS.map((f, i) => (i === 1 ? { id: f.id } : { id: f.id, passThreshold: 7 }));
    expect(() => passMarksFor(contractWith('pm.scheduling-v1', oneMissing), facets)).toThrow(`${SCHEDULING_FACETS[1].id} declares no pass threshold`);
  });

  it('throws when the subject surface or the contract itself is missing', () => {
    expect(() => passMarksFor(contractWith('pm.other-v1', []), JOB)).toThrow('pm.classifier-v1 is not in the published contract');
    expect(() => passMarksFor(null, JOB)).toThrow('not in the published contract');
    expect(() => passMarksFor({ error: 'nope' }, JOB)).toThrow('not in the published contract');
  });

  it('holds every dimension PM judges to a threshold in the contract (the snapshot of Life\'s template)', () => {
    for (const s of pmContract().surfaces.filter((x) => x.role !== 'judge' && x.status !== 'deprecated')) {
      const judged = s.dimensions.filter((d) => d.judgeSurfaceId).map((d) => d.id);
      if (judged.length) expect(() => passMarksFor(pmContract(), { subjectSurfaceId: s.id, dimensionIds: judged }), s.id).not.toThrow();
    }
  });

  it('reads the contract under the job\'s run mode, and throws when the read fails', async () => {
    const read = vi.fn(async () => contractWith('pm.classifier-v1', [{ id: 'classification_quality_judged', passThreshold: 7 }]));
    expect(await contractPassMarks({ ...JOB, runMode: 'eval' }, read)).toEqual({ classification_quality_judged: 7 });
    expect(read).toHaveBeenCalledWith('eval');
    await expect(contractPassMarks(JOB, async () => { throw new Error('lens contract read: 503'); })).rejects.toThrow('lens contract read: 503');
  });
});

describe('readPublishedContract', () => {
  afterEach(() => { vi.unstubAllGlobals(); delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

  it('reads the active version, then that version\'s snapshot, under the agent token and the run mode', async () => {
    process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
    const lens = publishedContractFetch();
    vi.stubGlobal('fetch', vi.fn(lens.fetch));
    const contract = await readPublishedContract('eval');
    expect(contract).toEqual(pmContract());
    expect(lens.seen.map((r) => new URL(r.url).pathname + new URL(r.url).search))
      .toEqual(['/aperture/contract/version?agentId=rupert-swarm', `/lens/snapshots/${PUBLISHED_VERSION}`]);
    for (const r of lens.seen) expect(r.headers).toEqual({ Authorization: 'Bearer tok', 'x-holonograph-run-mode': 'eval' });
    expect(passMarksFor(contract, JOB)).toEqual({ classification_quality_judged: 7 });
  });

  it('the contract summary carries no thresholds, so it can\'t stand in for the snapshot', () => {
    const summary = { surfaces: pmContract().surfaces.map((s) => ({ id: s.id, dimensionIds: s.dimensions.map((d) => d.id) })) };
    expect(() => passMarksFor(summary, JOB)).toThrow('declares no pass threshold');
  });

  it('throws on a failed version or snapshot read, a snapshot with no surface contract, and an unset token', async () => {
    process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    await expect(readPublishedContract('production')).rejects.toThrow('lens contract read: 503');
    const lens = publishedContractFetch();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => (url.includes('/lens/snapshots/') ? new Response('gone', { status: 404 }) : lens.fetch(url, init))));
    await expect(readPublishedContract('production')).rejects.toThrow(`lens snapshot read ${PUBLISHED_VERSION}: 404`);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => (url.includes('/lens/snapshots/') ? new Response(JSON.stringify({ snapshot: { versionId: PUBLISHED_VERSION } }), { status: 200 }) : lens.fetch(url, init))));
    await expect(readPublishedContract('production')).rejects.toThrow('no surfaceContract');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNRESET'); }));
    await expect(readPublishedContract('production')).rejects.toThrow('ECONNRESET');
    delete process.env['HOLONOGRAPH_AGENT_TOKEN'];
    await expect(readPublishedContract('production')).rejects.toThrow('HOLONOGRAPH_AGENT_TOKEN unset');
  });
});

describe('job identity and dispatch', () => {
  it('keeps one job per judge on a subject', () => {
    expect(judgeJobId('e', 'j1')).not.toBe(judgeJobId('e', 'j2'));
    expect(judgeJobId('e1', 'j')).not.toBe(judgeJobId('e2', 'j'));
  });

  it('dispatches only on the transition into queued', () => {
    expect(shouldDispatchJudge(null, { status: 'queued' })).toBe(true);
    expect(shouldDispatchJudge({ status: 'failed' }, { status: 'queued' })).toBe(true);
    const queued = (ms: number) => ({ status: 'queued', queuedAt: { toMillis: () => ms } });
    expect(shouldDispatchJudge(queued(1), queued(1))).toBe(false);
    expect(shouldDispatchJudge(queued(1), queued(2))).toBe(true);
    expect(shouldDispatchJudge({ status: 'queued' }, { status: 'running' })).toBe(false);
    expect(shouldDispatchJudge({ status: 'running' }, null)).toBe(false);
  });

  it('builds the tags the lens resolver matches on', () => {
    expect(verdictTags(JOB)).toEqual(['judge.subject-event=evt-subject', 'judge.verdict-linked=classification_quality_judged']);
  });
});

describe('the retry sweep', () => {
  const NOW = 1_000_000;
  const at = (job: Parameters<typeof retryAction>[0]) => retryAction(job, NOW, JUDGE_MAX_ATTEMPTS, 1000);

  it('requeues a failed job with attempts left, and gives up on one without', () => {
    expect(at({ status: 'failed', attempts: 1 })).toBe('requeue');
    expect(at({ status: 'failed', attempts: JUDGE_MAX_ATTEMPTS })).toBe('give-up');
  });

  it('treats a running job as dead only past its lease', () => {
    expect(at({ status: 'running', attempts: 1, leaseUntilMs: NOW + 1 })).toBe('leave');
    expect(at({ status: 'running', attempts: 1, leaseUntilMs: NOW - 1 })).toBe('requeue');
    expect(at({ status: 'running', attempts: JUDGE_MAX_ATTEMPTS, leaseUntilMs: NOW - 1 })).toBe('give-up');
  });

  it('starts a queued job again only once its dispatch is overdue', () => {
    expect(at({ status: 'queued', queuedAtMs: NOW - 999 })).toBe('leave');
    expect(at({ status: 'queued', queuedAtMs: NOW - 1000 })).toBe('requeue');
  });

  it('never touches finished work', () => {
    expect(at({ status: 'done', attempts: 1 })).toBe('leave');
    expect(at({ status: 'gave-up', attempts: JUDGE_MAX_ATTEMPTS })).toBe('leave');
  });
});

describe('scoreJudgeJob', () => {
  it('runs the classifier judge with its own tool and full-prompt caps', async () => {
    const a = answering({ score: 6, rationale: 'r' });
    const out = await scoreJudgeJob(JOB, a.client, MARKS);
    expect(a.calls[0]).toMatchObject({ system: PM_CLASSIFIER_QUALITY_RUBRIC, tool_choice: { type: 'tool', name: 'report_classification_quality' } });
    expect(a.calls[0].messages[0].content).toContain('[SYSTEM]\nS\n\n[USER]\nI');
    expect(out.score).toBe(6);
    expect((out.outcome as any).dimensions[0].judge).toMatchObject({ contextScope: 'full_generating_prompt', groundingCaps: '24000', model: 'served-model' });
  });

  it('runs the draft judge on the ticket status, never the surface prompt', async () => {
    const a = answering({ score: 1, rationale: 'r' });
    const job: JudgeJob = { ...JOB, kind: 'draft', dimensionIds: ['draft_quality_judged'], judgeSurfaceId: 'pm.draft-voice.quality-v1', rubric: DRAFT_VOICE_QUALITY_RUBRIC, ticketStatus: 'receipt_ack' };
    const out = await scoreJudgeJob(job, a.client, MARKS);
    expect(a.calls[0].messages[0].content).toBe('TICKET STATUS: receipt_ack\n\nDRAFT:\nO');
    expect((out.outcome as any).dimensions[0]).toMatchObject({ passed: false, judge: { contextScope: 'rubric_actual_expected' } });
  });

  it('runs the spam judge on the haiku tool', async () => {
    const a = answering({ score: 9, rationale: 'r' });
    await scoreJudgeJob({ ...JOB, kind: 'spam', dimensionIds: ['spam_quality_judged'], judgeSurfaceId: 'pm.spam-filter.quality-v1' }, a.client, MARKS);
    expect(a.calls[0]).toMatchObject({ model: 'claude-haiku-5-5', system: SPAM_FILTER_QUALITY_RUBRIC, tool_choice: { name: 'report_quality' } });
  });

  it('leads the chat judge with the grounding facts and asks for the claim', async () => {
    const a = answering({ score: 8, rationale: 'r', assertions: [] });
    const job: JudgeJob = {
      ...JOB, kind: 'chat', dimensionIds: ['chat_quality_judged'], rubric: 'R', groundingFacts: '[GROUNDING FACTS]',
      claim: { kinds: ['tool-not-invoked'], instructions: 'CLAIM' },
    };
    const out = await scoreJudgeJob(job, a.client, MARKS);
    expect((out.outcome as any).dimensions[0].claim).toEqual({ status: 'emitted', assertions: [] });
    expect(a.calls[0].system).toBe('R\n\nCLAIM');
    expect(a.calls[0].messages[0].content.startsWith('[GROUNDING FACTS]')).toBe(true);
    expect(a.calls[0].tools[0].input_schema.required).toContain('assertions');
  });

  const CHAT: JudgeJob = { ...JOB, kind: 'chat', dimensionIds: ['chat_quality_judged'], judgeSurfaceId: 'pm.gchat-chat.quality-v1', rubric: 'R' };

  it('shows the chat judge the message a long email would have pushed out, and the whole email', async () => {
    const a = answering({ score: 8, rationale: 'r' });
    const surfaceInput = `history ${'h'.repeat(4_000)} QUESTION ${'e'.repeat(60_000)} THE FACT ${'e'.repeat(60_000)}`;
    await scoreJudgeJob({ ...CHAT, surfaceInput, question: 'Is the audit thread settled?' }, a.client, MARKS);
    const seen = a.calls[0].messages[0].content;
    expect(seen).toContain(surfaceInput);
    expect(seen.indexOf('Is the audit thread settled?')).toBeGreaterThan(seen.indexOf('THE FACT'));
  });

  it('keeps the message and says so when even that much has to be cut', async () => {
    const a = answering({ score: 8, rationale: 'r' });
    await scoreJudgeJob({ ...CHAT, surfaceInput: 'e'.repeat(290_000), question: 'Is it settled?' }, a.client, MARKS);
    expect(a.calls[0].messages[0].content).toMatch(/chars of the middle omitted/);
    expect(a.calls[0].messages[0].content).toContain('Is it settled?');
    expect(a.calls[0].messages[0].content.length).toBeLessThan(210_000);
  });

  it('lets the chat judge think, and asks for the score last', async () => {
    for (const claim of [undefined, { kinds: ['tool-not-invoked' as const], instructions: 'CLAIM' }]) {
      const a = answering({ score: 8, rationale: 'r', assertions: [] });
      await scoreJudgeJob({ ...CHAT, claim }, a.client, MARKS);
      expect(a.calls[0]).toMatchObject({ tool_choice: { type: 'auto' }, thinking: { type: 'adaptive' } });
      const fields = Object.keys(a.calls[0].tools[0].input_schema.properties);
      expect(fields.at(-1)).toBe('score');
      expect(fields).not.toContain('reasoning');   // Claude refuses the whole call when a field asks for it
    }
  });

  it('scores facets in one call and averages them for the job record', async () => {
    const a = answering({ sched_accuracy_judged_score: 4, sched_accuracy_judged_rationale: 'r', sched_efficacy_judged_score: 6, sched_efficacy_judged_rationale: 'r', sched_quality_judged_score: 8, sched_quality_judged_rationale: 'r' });
    const job: JudgeJob = { ...JOB, kind: 'facets', dimensionIds: SCHEDULING_FACETS.map((f) => f.id), judgeSurfaceId: 'pm.scheduling.facets-v1', facets: SCHEDULING_FACETS };
    const out = await scoreJudgeJob(job, a.client, MARKS);
    expect(a.calls).toHaveLength(1);
    expect(out.score).toBe(6);
    expect((out.outcome as any).dimensions.map((d: any) => d.dimensionId)).toEqual(SCHEDULING_FACETS.map((f) => f.id));
  });

  it('throws, so the job retries, when the judge returns no score', async () => {
    const a = answering({ rationale: 'no score' });
    await expect(scoreJudgeJob(JOB, a.client, MARKS)).rejects.toThrow('missing score');
    const failing = { messages: { create: async () => { throw new Error('lens down'); } } };
    await expect(scoreJudgeJob(JOB, failing, MARKS)).rejects.toThrow('lens down');
  });
});

describe('runJudgeJob', () => {
  it('scores on the lens client and commits the verdict', async () => {
    const report = vi.fn(async (o: any) => o.eventId as string);
    const out = await runJudgeJob(JOB, { passMarks: async () => MARKS, judge: async () => ({ client: {}, report }), score: async (j, _c, m) => ({ score: 7.5, outcome: verdictOutcome(j, SCORED, m) }) });
    expect(out).toEqual({ verdictEventId: 'evt-verdict', score: 7.5 });
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('scores at the marks it read for this job', async () => {
    const report = vi.fn(async (o: any) => o.eventId as string);
    const score = vi.fn(async (j: JudgeJob, _c: any, m: PassMarks) => ({ score: 6.5, outcome: verdictOutcome(j, { ...SCORED, score: 6.5 }, m) }));
    await runJudgeJob(JOB, { passMarks: async () => ({ classification_quality_judged: 7 }), judge: async () => ({ client: {}, report }), score });
    expect(score.mock.calls[0][2]).toEqual({ classification_quality_judged: 7 });
    expect(report.mock.calls[0][0].dimensions[0]).toMatchObject({ passed: false, expected: ">=7 (the contract's pass threshold)" });
  });

  it('commits nothing when scoring fails', async () => {
    const report = vi.fn();
    await expect(runJudgeJob(JOB, { passMarks: async () => MARKS, judge: async () => ({ client: {}, report }), score: async () => { throw new Error('no score'); } })).rejects.toThrow('no score');
    expect(report).not.toHaveBeenCalled();
  });

  it('throws before any judge call when the contract can\'t be read or declares no threshold', async () => {
    for (const read of [
      async () => { throw new Error('lens contract read: 503'); },
      async () => contractWith('pm.classifier-v1', [{ id: 'classification_quality_judged' }]),
    ]) {
      const judge = vi.fn();
      const report = vi.fn();
      await expect(runJudgeJob(JOB, { passMarks: (j) => contractPassMarks(j, read), judge, score: vi.fn() })).rejects.toThrow();
      expect(judge).not.toHaveBeenCalled();
      expect(report).not.toHaveBeenCalled();
    }
  });
});

describe('a verdict leaves on both channels', () => {
  const job = { judgeSurfaceId: 'pm.classifier.quality-v1', correlationId: 'c1' } as unknown as JudgeJob;
  it('flushes the client after the verdict is reported', async () => {
    const order: string[] = [];
    const client = {
      messages: { create: async () => ({ reportOutcome: async () => { order.push('report'); return 'evt-v'; }, result: { result: { content: [] } } }) },
      shutdown: async () => { order.push('shutdown'); },
    };
    const j = judgeOn(client, job);
    await j.client.messages.create({ system: 's', messages: [{ content: 'u' }] });
    expect(await j.report({})).toBe('evt-v');
    await j.close?.();
    expect(order).toEqual(['report', 'shutdown']);
  });

  it('flushes before rethrowing when the judge call fails or comes back not ok, so the sweep retries a clean job', async () => {
    const shutdown = vi.fn(async () => undefined);
    const j = judgeOn({ messages: { create: async () => { throw new Error('503'); } }, shutdown }, job);
    await expect(j.client.messages.create({ system: 's', messages: [{ content: 'u' }] })).rejects.toThrow('503');
    expect(shutdown).toHaveBeenCalledTimes(1);
    const notOk = vi.fn(async () => undefined);
    const k = judgeOn({ messages: { create: async () => ({ result: { result: { ok: false, error: { type: 'x' } } } }) }, shutdown: notOk }, job);
    await expect(k.client.messages.create({ system: 's', messages: [{ content: 'u' }] })).rejects.toThrow('judge call not ok');
    expect(notOk).toHaveBeenCalledTimes(1);
  });

  it('closes the client when scoring yields no verdict', async () => {
    const close = vi.fn(async () => undefined);
    await expect(runJudgeJob(JOB, { passMarks: async () => MARKS, judge: async () => ({ client: {}, report: vi.fn(), close }), score: async () => { throw new Error('no score'); } })).rejects.toThrow('no score');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
