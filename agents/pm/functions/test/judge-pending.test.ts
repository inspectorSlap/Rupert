import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { judgePendingDimensionId } from '@holonograph/types-public';

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/logger', () => log);

import { FakeLens, lensDeps, overloaded, text, toolCall, type LensReply } from './helpers/fake-lens';
import { pmContract, surfaceOf } from './helpers/contract';
import { lensCall } from '../src/platform/lens-call';
import { pendingTag } from '../src/judges/job';
import { spamJudgeSample } from '../src/judges/registry';

const BASE = { system: 'S', user: 'U', model: 'claude-haiku-5-5', correlationId: 'c1', runMode: 'production' };
const NOT_SAMPLED = Array.from({ length: 200 }, (_, i) => `c${i}`).find((c) => !spamJudgeSample(c)) as string;

const JUDGED: Array<{ name: string; surfaceId: string; intent: string; reply: LensReply; req?: Record<string, unknown> }> = [
  { name: 'classifier', surfaceId: 'pm.classifier-v1', intent: 'classify', reply: text('{"action":"create"}'), req: { pinModel: true } },
  { name: 'draft', surfaceId: 'pm.draft-voice-v1', intent: 'draft-voice', reply: text('a draft'), req: { model: 'claude-sonnet-5-5' } },
  { name: 'spam, unsure', surfaceId: 'pm.spam-filter-v1', intent: 'spam-filter', reply: toolCall('report_spam_classification', { category: 'unsure', reasoning: 'r' }), req: { substrate: { 'spam.kind': 'inbound-triage' } } },
  { name: 'gchat', surfaceId: 'pm.gchat-chat-v1', intent: 'gchat', reply: text('done'), req: { model: 'claude-sonnet-5' } },
  { name: 'dashboard', surfaceId: 'pm.dashboard-chat-v1', intent: 'pm-dashboard-chat', reply: text('done'), req: { model: 'claude-sonnet-5' } },
  { name: 'scheduling', surfaceId: 'pm.scheduling-v1', intent: 'scheduling', reply: toolCall('report_scheduling_decision', { intent: 'hold' }), req: { model: 'claude-sonnet-5' } },
];

const pending = (event: any) => event.surface.cohortTags.map(judgePendingDimensionId).filter(Boolean);

let lens: FakeLens;
beforeEach(() => { process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok'; lens = new FakeLens(); vi.clearAllMocks(); });
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; delete process.env['SWARM_JUDGE_DISABLED']; });

describe.each(JUDGED)('a judged $name call', (c) => {
  const call = async () => {
    lens.reply(c.reply);
    const deps = lensDeps(lens);
    await lensCall(c.surfaceId, { ...BASE, intent: c.intent, ...c.req } as any, deps);
    return { deps, event: lens.events[0], job: deps.enqueueJudge.mock.calls[0]?.[0] };
  };

  it('says pending exactly what it queued, on the event it queued against', async () => {
    const { deps, event, job } = await call();
    expect(deps.enqueueJudge).toHaveBeenCalledTimes(1);
    expect(pending(event)).toEqual(job.dimensionIds);
    expect(job.subjectEventId).toBe(event.eventId);
    expect(job.subjectSurfaceId).toBe(c.surfaceId);
  });

  it('owes the dimensions the contract links to that judge surface, no more and no fewer', async () => {
    const { job } = await call();
    const linked = surfaceOf(c.surfaceId).dimensions.filter((d) => d.judgeSurfaceId).map((d) => [d.id, d.judgeSurfaceId]);
    expect(job.dimensionIds.map((d: string) => [d, job.judgeSurfaceId])).toEqual(linked);
  });

  it('owes nothing, and promises nothing, under the kill switch', async () => {
    process.env['SWARM_JUDGE_DISABLED'] = 'true';
    const { deps, event } = await call();
    expect(pending(event)).toEqual([]);
    expect(deps.enqueueJudge).not.toHaveBeenCalled();
  });

  it('queues nothing when the event didn\'t land: no subject to link to', async () => {
    lens.rejectEvents = true;
    const { deps } = await call();
    expect(deps.enqueueJudge).not.toHaveBeenCalled();
  });

  it('owes nothing for a failed call, and promises nothing on its trace', async () => {
    lens.reply(overloaded(529));
    const deps = lensDeps(lens);
    await lensCall(c.surfaceId, { ...BASE, intent: c.intent, ...c.req } as any, deps).catch(() => undefined);
    expect(pending(lens.events[0])).toEqual([]);
    expect(deps.enqueueJudge).not.toHaveBeenCalled();
  });

  it('owes nothing for an empty reply: there is nothing to score', async () => {
    lens.reply({ content: [] });
    const deps = lensDeps(lens);
    await lensCall(c.surfaceId, { ...BASE, intent: c.intent, ...c.req } as any, deps);
    expect(pending(lens.events[0])).toEqual([]);
    expect(deps.enqueueJudge).not.toHaveBeenCalled();
  });
});

describe('every judged dimension in the contract', () => {
  it('is one a call above owes, so nothing the lens waits for is never queued', () => {
    const covered = JUDGED.map((c) => c.surfaceId);
    const judged = pmContract().surfaces.filter((s) => s.role !== 'judge' && s.dimensions.some((d) => d.judgeSurfaceId)).map((s) => s.id);
    expect(judged.sort()).toEqual([...covered].sort());
  });
});

describe('calls that owe nothing', () => {
  const quiet = async (surfaceId: string, req: Record<string, unknown>, reply: LensReply) => {
    lens.reply(reply);
    const deps = lensDeps(lens);
    await lensCall(surfaceId, { ...BASE, ...req } as any, deps);
    expect(pending(lens.events[0])).toEqual([]);
    expect(deps.enqueueJudge).not.toHaveBeenCalled();
  };

  it('an unjudged surface', () => quiet('pm.ticket-comment-v1', { intent: 'ticket-comment' }, text('{}')));
  it('a chat tool turn: only the terminal answer is judged', () => quiet('pm.gchat-chat-v1', { intent: 'gchat', model: 'claude-sonnet-5' }, { content: [{ kind: 'text', text: 'checking' }, { kind: 'tool_use', toolUseId: 't', toolName: 'search_gmail', input: {} }], stopReason: 'tool_use' }));
  it('a confident spam verdict outside the sample', () => quiet('pm.spam-filter-v1', { intent: 'spam-filter', correlationId: NOT_SAMPLED, substrate: { 'spam.kind': 'inbound-triage' } }, toolCall('report_spam_classification', { category: 'spam', reasoning: 'r' })));
  it('employee triage', () => quiet('pm.spam-filter-v1', { intent: 'spam-filter', substrate: { 'spam.kind': 'employee-triage' } }, toolCall('report_employee_classification', { isBusinessRelated: true, reasoning: 'r' })));
  it('a scheduling turn with no decision', () => quiet('pm.scheduling-v1', { intent: 'scheduling', model: 'claude-sonnet-5' }, text('no')));
});

describe('a job that can\'t be queued', () => {
  const twoJudges = async () => ({
    output: 'o', subjectColumns: {},
    judges: [
      { kind: 'chat' as const, judgeSurfaceId: 'pm.gchat-chat.quality-v1', dimensionIds: ['chat_quality_judged'], rubric: 'R' },
      { kind: 'facets' as const, judgeSurfaceId: 'pm.scheduling.facets-v1', dimensionIds: ['sched_quality_judged'] },
    ],
  });

  it('costs nothing but the verdict: the answer stands', async () => {
    lens.reply(text('done'));
    const deps = lensDeps(lens);
    deps.enqueueJudge.mockRejectedValue(new Error('firestore down'));
    const r = await lensCall('pm.gchat-chat-v1', { ...BASE, intent: 'gchat', model: 'claude-sonnet-5' } as any, deps);
    expect(r.content).toEqual([{ type: 'text', text: 'done' }]);
    expect(r.eventId).toBe(lens.events[0].eventId);
  });

  it('stays pending on the event and logs an error, so the loss shows as stuck, not absent', async () => {
    lens.reply(text('done'));
    const deps = lensDeps(lens);
    deps.enqueueJudge.mockRejectedValue(new Error('firestore down'));
    await lensCall('pm.gchat-chat-v1', { ...BASE, intent: 'gchat', model: 'claude-sonnet-5' } as any, deps);
    expect(lens.events[0].surface.cohortTags).toContain(pendingTag('chat_quality_judged'));
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('judge job not queued'), expect.objectContaining({ judge: 'pm.gchat-chat.quality-v1', eventId: lens.events[0].eventId }));
  });

  it('doesn\'t stop the next job in the plan', async () => {
    const deps = lensDeps(lens, { plan: twoJudges });
    deps.enqueueJudge.mockRejectedValueOnce(new Error('firestore down'));
    await lensCall('pm.gchat-chat-v1', { ...BASE, intent: 'gchat', model: 'claude-sonnet-5' } as any, deps);
    expect(deps.enqueueJudge).toHaveBeenCalledTimes(2);
  });
});

describe('what a job holds', () => {
  it('is what the judge needs, with the caller\'s prompt and the grounding facts', async () => {
    lens.reply(text('a draft'));
    const deps = lensDeps(lens);
    await lensCall('pm.draft-voice-v1', { ...BASE, intent: 'draft-voice', model: 'claude-sonnet-5-5', substrate: { 'draft.ticket_status_at_call_time': 'deployed', 'grounding.brand': 'b1', 'cohort.direct': 'true' } } as any, deps);
    const job = deps.enqueueJudge.mock.calls[0][0];
    expect(job).toMatchObject({ kind: 'draft', ticketStatus: 'deployed', surfaceSystem: 'S', surfaceInput: 'U', output: 'a draft', correlationId: 'c1', runMode: 'production' });
    expect(job.groundingFacts).toContain('brand: b1');
    expect(job.groundingFacts).toContain('direct: true');
  });

  it('holds a multi-turn exchange as the judge will read it', async () => {
    const messages = [{ role: 'user' as const, content: 'the question' }];
    lens.reply(text('the answer'));
    const deps = lensDeps(lens);
    await lensCall('pm.gchat-chat-v1', { ...BASE, intent: 'gchat', user: undefined, messages, model: 'claude-sonnet-5' } as any, deps);
    expect(deps.enqueueJudge.mock.calls[0][0].surfaceInput).toBe(JSON.stringify(messages));
  });

  it('stamps the rubric version on the subject the verdict will link to', async () => {
    lens.reply(text('{"action":"create"}'));
    await lensCall('pm.classifier-v1', { ...BASE, intent: 'classify', pinModel: true } as any, lensDeps(lens));
    const always = surfaceOf('pm.classifier-v1').substrateColumns.find((c) => c.id === 'prompt_versions.classifier_judge');
    expect(always?.emissionExpectation).toBe('always');
    expect(lens.events[0].substrate.columns['prompt_versions.classifier_judge']).toHaveLength(16);
  });
});
