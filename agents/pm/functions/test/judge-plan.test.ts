import { describe, it, expect, afterEach } from 'vitest';
import { planJudges, type PlanInput } from '../src/judges/plan';
import { PM_CLASSIFIER_QUALITY_RUBRIC_HASH, DRAFT_VOICE_QUALITY_RUBRIC_HASH, spamJudgeSample } from '../src/judges/registry';
import { PM_DASHBOARD_QUALITY_RUBRIC, PM_GCHAT_QUALITY_RUBRIC, SCHEDULING_FACETS } from '../src/judges/rubrics';

const text = (t: string) => [{ type: 'text', text: t }];
const tool = (name: string, input: unknown) => [{ type: 'tool_use', id: 't1', name, input }];
const input = (over: Partial<PlanInput>): PlanInput => ({ intent: 'classify', surfaceId: 'pm.classifier-v1', content: text('{}'), substrate: {}, correlationId: 'c1', ...over });

afterEach(() => { delete process.env['SWARM_JUDGE_DISABLED']; delete process.env['SWARM_CLAIM_HARNESS_DISABLED']; });

describe('classify', () => {
  it('owes the holistic judge on its own surface', async () => {
    const p = await planJudges(input({}));
    expect(p.judges).toEqual([{ kind: 'classifier', judgeSurfaceId: 'pm.classifier.quality-v1', dimensionIds: ['classification_quality_judged'] }]);
  });

  it('stamps the rubric version on every classify event, judged or not', async () => {
    process.env['SWARM_JUDGE_DISABLED'] = 'true';
    const p = await planJudges(input({}));
    expect(p.judges).toEqual([]);
    expect(p.subjectColumns['prompt_versions.classifier_judge']).toBe(PM_CLASSIFIER_QUALITY_RUBRIC_HASH);
  });

  it('sets singular_operator_pattern_present only on a match', async () => {
    expect((await planJudges(input({ content: text('Robin will handle this') }))).subjectColumns['singular_operator_pattern_present']).toBe('true');
    expect((await planJudges(input({ content: text('The team completed this') }))).subjectColumns).not.toHaveProperty('singular_operator_pattern_present');
  });

  it('feeds the judge the tool input when the decision is a tool call', async () => {
    const p = await planJudges(input({ content: tool('report', { action: 'create' }) }));
    expect(p.output).toBe('{"action":"create"}');
  });
});

describe('chat', () => {
  const gchat = { intent: 'gchat', surfaceId: 'pm.gchat-chat-v1' };

  it('judges only the terminal answer, and marks every turn', async () => {
    const midLoop = await planJudges(input({ ...gchat, content: [...text('checking'), ...tool('query_clickup_tasks', {})] }));
    expect(midLoop.judges).toEqual([]);
    expect(midLoop.subjectColumns).toEqual({ tool_invocations: 'query_clickup_tasks', is_terminal_turn: 'false' });

    const answer = await planJudges(input({
      ...gchat, content: text('done'),
      messages: [{ role: 'assistant', content: tool('search_gmail', {}) }],
    }));
    expect(answer.subjectColumns).toEqual({ tool_invocations: 'search_gmail', is_terminal_turn: 'true' });
    expect(answer.judges[0]).toMatchObject({ kind: 'chat', judgeSurfaceId: 'pm.gchat-chat.quality-v1', dimensionIds: ['chat_quality_judged'], rubric: PM_GCHAT_QUALITY_RUBRIC });
  });

  it('gives the judge the message the reply answers, not a tool result or a nudge from the server after it', async () => {
    const messages = [
      { role: 'user', content: 'An older question' }, { role: 'assistant', content: 'An older answer' },
      { role: 'user', content: 'Is the audit thread settled?\n[Current date/time: Mon]' },
      { role: 'assistant', content: tool('search_gmail', {}) },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a long email' }] },
      { role: 'user', content: 'That reply was not sent: nothing was booked.' },
    ];
    expect((await planJudges(input({ ...gchat, content: text('done'), messages }))).judges[0].question).toContain('Is the audit thread settled?');
    expect((await planJudges(input({ ...gchat, content: text('done') }))).judges[0]).not.toHaveProperty('question');
  });

  it('solicits the tool-not-invoked claim on gchat only, under its kill switch', async () => {
    expect((await planJudges(input({ ...gchat, content: text('done') }))).judges[0].claim?.kinds).toEqual(['tool-not-invoked']);
    const dash = await planJudges(input({ intent: 'pm-dashboard-chat', surfaceId: 'pm.dashboard-chat-v1', content: text('done') }));
    expect(dash.judges[0]).toMatchObject({ judgeSurfaceId: 'pm.dashboard-chat.quality-v1', rubric: PM_DASHBOARD_QUALITY_RUBRIC });
    expect(dash.judges[0].claim).toBeUndefined();
    process.env['SWARM_CLAIM_HARNESS_DISABLED'] = 'true';
    expect((await planJudges(input({ ...gchat, content: text('done') }))).judges[0].claim).toBeUndefined();
  });
});

describe('draft-voice', () => {
  const draft = { intent: 'draft-voice', surfaceId: 'pm.draft-voice-v1' };

  it('scores against the ticket status the drafter saw', async () => {
    const p = await planJudges(input({ ...draft, content: text('a draft'), substrate: { 'draft.ticket_status_at_call_time': 'validate' } }));
    expect(p.judges[0]).toMatchObject({ kind: 'draft', judgeSurfaceId: 'pm.draft-voice.quality-v1', dimensionIds: ['draft_quality_judged'], ticketStatus: 'validate' });
    expect(p.subjectColumns).toEqual({ 'prompt_versions.draft_quality_judged': DRAFT_VOICE_QUALITY_RUBRIC_HASH });
  });

  it('says unknown when no status came through, and keeps the version column with no draft text', async () => {
    expect((await planJudges(input({ ...draft, content: text('a draft') }))).judges[0].ticketStatus).toBe('unknown');
    const empty = await planJudges(input({ ...draft, content: tool('x', {}) }));
    expect(empty.judges).toEqual([]);
    expect(empty.subjectColumns).toHaveProperty(['prompt_versions.draft_quality_judged']);
  });
});

describe('spam-filter', () => {
  const spam = { intent: 'spam-filter', surfaceId: 'pm.spam-filter-v1', substrate: { 'spam.kind': 'inbound-triage' } };
  const sampledIn = Array.from({ length: 200 }, (_, i) => `c${i}`).find(spamJudgeSample) as string;
  const sampledOut = Array.from({ length: 200 }, (_, i) => `c${i}`).find((c) => !spamJudgeSample(c)) as string;

  it('always judges unsure', async () => {
    const p = await planJudges(input({ ...spam, correlationId: sampledOut, content: tool('report_spam_classification', { category: 'unsure' }) }));
    expect(p.judges[0]).toMatchObject({ kind: 'spam', judgeSurfaceId: 'pm.spam-filter.quality-v1', dimensionIds: ['spam_quality_judged'] });
  });

  it('samples confident verdicts by correlationId', async () => {
    const content = tool('report_spam_classification', { category: 'spam' });
    expect((await planJudges(input({ ...spam, correlationId: sampledIn, content }))).judges).toHaveLength(1);
    expect((await planJudges(input({ ...spam, correlationId: sampledOut, content }))).judges).toEqual([]);
  });

  it('never judges employee triage', async () => {
    const p = await planJudges(input({ ...spam, substrate: { 'spam.kind': 'employee-triage' }, correlationId: sampledIn, content: tool('report_employee_classification', { isBusinessRelated: true }) }));
    expect(p.judges).toEqual([]);
  });
});

describe('scheduling', () => {
  const scheduling = { intent: 'scheduling', surfaceId: 'pm.scheduling-v1' };
  const decision = { intent: 'propose', proposed_times: ['t1'], surface_now: false, target_meeting_id: null, conflict_move: null };

  it('stamps the decision as sched.* and owes the three facets in one call', async () => {
    const p = await planJudges(input({ ...scheduling, content: tool('report_scheduling_decision', decision) }));
    expect(p.subjectColumns).toEqual({
      'sched.intent': 'propose', 'sched.proposed_times': '["t1"]', 'sched.surface_now': 'false', 'sched.target_meeting_id': 'null', 'sched.conflict_move': 'null',
    });
    expect(p.judges[0]).toMatchObject({ kind: 'facets', judgeSurfaceId: 'pm.scheduling.facets-v1', dimensionIds: ['sched_accuracy_judged', 'sched_efficacy_judged', 'sched_quality_judged'], facets: SCHEDULING_FACETS });
  });

  it('owes nothing when the producer made no decision', async () => {
    expect(await planJudges(input({ ...scheduling, content: text('no') }))).toMatchObject({ judges: [], subjectColumns: {} });
  });
});

describe('every other surface', () => {
  it('owes nothing', async () => {
    expect(await planJudges(input({ intent: 'ticket-comment', surfaceId: 'pm.ticket-comment-v1', content: text('{}') }))).toEqual({ output: '', judges: [], subjectColumns: {} });
  });
});

