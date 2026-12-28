import * as logger from 'firebase-functions/logger';
import { closeLensClient, liveTraceHeaders, loadLensClient, openLensClient, readPublishedContract } from '../platform/lens-call';
import { JUDGE_MODEL_ANTHROPIC, type JudgeResult } from './quality';
import { runChatQualityJudge, runClassifierQualityJudge, runDraftQualityJudge, runFacetJudge, runSpamQualityJudge } from './registry';
import { facetOutcome, passMarksFor, shouldDispatchJudge, verdictOutcome, type JudgeJob, type PassMarks } from './job';
import { claimJudgeJob, settleJudgeJob } from './queue';

export interface MediatedJudge {
  client: any;
  report: (outcome: unknown) => Promise<string>;
  close?: () => Promise<unknown>;
}

export interface JudgeWorkerDeps {
  passMarks: (job: JudgeJob) => Promise<PassMarks>;
  judge: (job: JudgeJob) => Promise<MediatedJudge>;
  score: (job: JudgeJob, client: any, marks: PassMarks) => Promise<ScoredVerdict>;
}

export interface ScoredVerdict { score: number; outcome: unknown }

export function judgeOn(client: any, job: JudgeJob): MediatedJudge {
  let handle: any;
  return {
    client: {
      messages: {
        create: async (p: any) => {
          try {
            handle = await client.messages.create({
              surfaceId: job.judgeSurfaceId,
              systemOverride: String(p.system ?? ''),
              messages: [{ role: 'user', content: [{ kind: 'text', text: String(p.messages?.[0]?.content ?? '') }] }],
              correlationId: job.correlationId,
              ...(p.tools ? { tools: p.tools } : {}),
              ...(p.tool_choice ? { toolChoice: p.tool_choice } : {}),
              ...(typeof p.max_tokens === 'number' ? { maxOutputTokens: p.max_tokens } : {}),
              ...(p.thinking ? { vendorOptions: { thinking: p.thinking } } : {}),
            });
          } catch (err) {
            await closeLensClient(client);
            throw err;
          }
          const lr: any = handle?.result?.result ?? handle?.result;
          if (lr?.ok === false) {
            await closeLensClient(client);
            throw new Error(`judge call not ok: ${JSON.stringify(lr.error ?? {}).slice(0, 200)}`);
          }
          if (lr?.stopReason === 'refusal') {
            await closeLensClient(client);
            throw new Error(`the judge's model refused: ${lr.rawResponse?.stop_details?.category ?? 'no reason given'}`);
          }
          const blocks: any[] = Array.isArray(lr?.content) ? lr.content : [];
          return {
            content: blocks.map((b) => (b?.kind === 'tool_use'
              ? { type: 'tool_use', id: String(b.toolUseId ?? ''), name: String(b.toolName ?? ''), input: b.input }
              : { type: 'text', text: String(b?.text ?? '') })),
            usage: { input_tokens: lr?.tokens?.input ?? 0, output_tokens: lr?.tokens?.output ?? 0 },
            model: handle?.result?.record?.light?.servedModel ?? lr?.servedModel ?? '',
          };
        },
      },
    },
    report: async (outcome) => {
      let eventId: string;
      try {
        eventId = await handle.reportOutcome(outcome);
      } catch (err) {
        await closeLensClient(client);
        throw err;
      }
      if (await closeLensClient(client) === false) throw new Error(`the lens did not store verdict ${eventId}`);
      return eventId;
    },
    close: () => closeLensClient(client),
  };
}

async function mediatedJudge(job: JudgeJob): Promise<MediatedJudge> {
  const mod = await loadLensClient();
  return judgeOn(await openLensClient(
    mod, { runMode: job.runMode, correlationId: job.correlationId, model: JUDGE_MODEL_ANTHROPIC }, undefined, liveTraceHeaders,
  ), job);
}

function scored(result: JudgeResult): number {
  if (!result.ok || typeof result.score !== 'number') throw new Error(result.error ?? 'judge returned no score');
  return result.score;
}

function runOne(job: JudgeJob, client: any): Promise<JudgeResult> {
  switch (job.kind) {
    case 'classifier': return runClassifierQualityJudge(job.surfaceSystem, job.surfaceInput, job.output, client);
    case 'draft':      return runDraftQualityJudge(job.rubric ?? '', job.ticketStatus ?? 'unknown', job.output, client);
    case 'spam':       return runSpamQualityJudge(job.surfaceSystem, job.surfaceInput, job.output, client);
    case 'chat':       return runChatQualityJudge(job.rubric ?? '', job.surfaceSystem, job.surfaceInput, job.output, client, undefined, job.claim, job.groundingFacts, job.question);
    default:           throw new Error(`no runner for judge kind ${job.kind}`);
  }
}

export async function scoreJudgeJob(job: JudgeJob, client: any, marks: PassMarks): Promise<ScoredVerdict> {
  if (job.kind === 'facets') {
    const r = await runFacetJudge(job.facets ?? [], job.surfaceSystem, job.surfaceInput, job.output, client, job.groundingFacts);
    if (!r.ok) throw new Error(r.error ?? 'facet judge returned no scores');
    return { score: r.results.reduce((sum, f) => sum + f.score, 0) / r.results.length, outcome: facetOutcome(job, r.results, marks) };
  }
  const result = await runOne(job, client);
  return { score: scored(result), outcome: verdictOutcome(job, result, marks) };
}

export async function contractPassMarks(job: JudgeJob, read: (runMode: string) => Promise<unknown> = readPublishedContract): Promise<PassMarks> {
  return passMarksFor(await read(job.runMode), job);
}

const LIVE: JudgeWorkerDeps = { passMarks: contractPassMarks, judge: mediatedJudge, score: scoreJudgeJob };

export async function runJudgeJob(job: JudgeJob, deps: JudgeWorkerDeps = LIVE): Promise<{ verdictEventId: string; score: number }> {
  const marks = await deps.passMarks(job);
  const { client, report, close } = await deps.judge(job);
  try {
    const { score: value, outcome } = await deps.score(job, client, marks);
    return { verdictEventId: await report(outcome), score: value };
  } finally {
    await close?.();
  }
}

export async function dispatchJudgeJob(
  id: string,
  before: Parameters<typeof shouldDispatchJudge>[0],
  after: Parameters<typeof shouldDispatchJudge>[1],
  run: (job: JudgeJob) => Promise<{ verdictEventId: string; score: number }> = runJudgeJob,
): Promise<void> {
  if (!shouldDispatchJudge(before, after)) return;
  const job = await claimJudgeJob(id);
  if (!job) return;
  try {
    await settleJudgeJob(id, job.attemptId, { ok: true, ...(await run(job)) });
  } catch (err: any) {
    logger.error('judge job failed — the schedule retries it', { id, attempt: job.attempts, err: err?.message });
    await settleJudgeJob(id, job.attemptId, { ok: false, error: String(err?.message ?? err) });
  }
}
