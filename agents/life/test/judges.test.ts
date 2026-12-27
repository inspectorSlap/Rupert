import './fixtures/profile';
import { afterEach, describe, expect, it } from 'vitest';
import { bindJudges, judgesFor } from '../src/judges/registry';
import { planJudges } from '../src/judges/plan';
import { judgeRubric } from '../src/judges/rubric';
import { runJudgeJob } from '../src/judges/worker';
import { keepEnds, type JudgeJob } from '../src/judges/job';

const text = (t: string) => ({ type: 'text', text: t });
const chat = judgesFor('life.chat-response-v1')!;
afterEach(() => bindJudges('life.chat-response-v1', chat));

describe('which answers are judged', () => {
  it('a chat answer owes one verdict, and a turn that only calls tools owes none', () => {
    expect(planJudges('life.chat-response-v1', [text('It rained.')])).toMatchObject({ output: 'It rained.', judges: [{ judgeSurfaceId: 'life.chat-response.quality-v1', dimensionIds: ['chat_quality_judged'] }] });
    expect(planJudges('life.chat-response-v1', [text('Looking'), { type: 'tool_use', name: 'get_health', input: {} }]).judges).toEqual([]);
  });

  it('a draft that will be rewritten owes no verdict', () => {
    expect(planJudges('life.chat-response-v1', [text('Draft')], { 'chat.draft': 'true' }).judges).toEqual([]);
  });

  it('the morning card is judged from its tool call, and other surfaces are not judged', () => {
    const card = planJudges('life.morning-brief-v3', [{ type: 'tool_use', name: 'write_card', input: { opening_line: 'Hi' } }]);
    expect(card).toMatchObject({ output: '{"opening_line":"Hi"}', judges: [{ dimensionIds: ['morning_card'] }] });
    expect(planJudges('life.weekly-summary-v1', [text('A week')]).judges).toEqual([]);
  });

  it("an installation's own rubrics replace the generic ones, or turn judging off", () => {
    const own = ['a', 'b'].map((n) => judgeRubric({ judgeSurfaceId: `life.chat-response.${n}-v1`, judges: 'life.chat-response-v1', dimensionId: n, text: `Rubric ${n}` }));
    bindJudges('life.chat-response-v1', { rubrics: own });
    expect(planJudges('life.chat-response-v1', [text('x')]).judges.map((j) => j.rubric)).toEqual(['Rubric a', 'Rubric b']);
    bindJudges('life.chat-response-v1', { rubrics: [] });
    expect(planJudges('life.chat-response-v1', [text('x')]).judges).toEqual([]);
    expect(() => bindJudges('life.morning-brief-v3', { rubrics: own })).toThrow(/judges life.chat-response-v1/);
  });
});

describe('scoring a job', () => {
  it('a prompt too long to store keeps its start and its most recent part', () => {
    expect(keepEnds('short', 10)).toBe('short');
    expect(keepEnds('START' + 'x'.repeat(50) + 'LATER', 10)).toMatch(/^START\n.*50 characters.*\nLATER$/);
  });

  const job: JudgeJob = {
    judgeSurfaceId: 'life.chat-response.quality-v1', dimensionIds: ['chat_quality_judged'], rubric: 'R', rubricFile: 'f#RUBRIC',
    subjectEventId: 'subject', subjectSurfaceId: 'life.chat-response-v1', correlationId: 'c', runMode: 'production',
    surfaceSystem: 'S', surfaceInput: 'I', output: 'O', groundingFacts: '', verdictEventId: 'verdict', status: 'running', attempts: 1,
  };
  function lens(input: unknown) {
    const seen: any = { closed: 0 };
    return {
      seen,
      open: async () => ({
        messages: { create: async (req: any) => {
          seen.request = req;
          return { result: { ok: true, servedModel: 'claude-haiku-5-5', content: [{ kind: 'tool_use', toolName: 'report_quality', toolUseId: 't', input }] }, reportOutcome: async (o: any) => { seen.outcome = o; } };
        } },
        shutdown: async () => { seen.closed++; },
      }),
    };
  }

  it('runs on the judge surface and records a verdict linked to the answer', async () => {
    const l = lens({ score: 6.5, rationale: 'Late.' });
    expect(await runJudgeJob(job, { open: l.open, passMark: async () => 7 })).toEqual({ score: 6.5 });
    expect(l.seen.request).toMatchObject({ surfaceId: 'life.chat-response.quality-v1', systemOverride: 'R', correlationId: 'c' });
    expect(l.seen.outcome).toMatchObject({ eventId: 'verdict', cohortTags: ['judge.subject-event=subject', 'judge.verdict-linked=chat_quality_judged'], dimensions: [{ dimensionId: 'chat_quality_judged', passed: false, score: 6.5, rationale: 'Late.' }] });
    expect(l.seen.closed).toBe(1);
  });

  it('fails, so it is retried, when there is no score', async () => {
    const l = lens({});
    await expect(runJudgeJob(job, { open: l.open, passMark: async () => 7 })).rejects.toThrow(/score/);
    expect(l.seen.outcome).toBeUndefined();
    expect(l.seen.closed).toBe(1);
  });
});
