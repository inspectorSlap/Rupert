// ─── The judge worker: score a job on the lens, then commit the verdict ─────────────────────────
// Ported from RupertLife functions/src/judges/worker.ts. The call runs on the judge's own surface under RupertHome's token,
// so the lens observes the served model and the verdict shares the subject's source. There is no fallback: a verdict that
// can't reach the lens has nowhere to land, so a failure throws and the sweep retries the job.
import { closeLensClient, fromCanonicalContent, loadLensClient, openLensClient, readActiveSurfaceContract, toCanonicalMessages } from '../platform/lens-call';
import { contractPassMark, verdictOutcome, type JudgeJob } from './job';
import { JUDGE_MODEL_ANTHROPIC, runQualityJudge } from './quality';

export interface JudgeWorkerDeps {
  open: (job: JudgeJob) => Promise<any>;
  passMark: (job: JudgeJob) => Promise<number>;
}

const LIVE: JudgeWorkerDeps = {
  open: async (job) => openLensClient(await loadLensClient(), { runMode: job.runMode, correlationId: job.correlationId, model: JUDGE_MODEL_ANTHROPIC }),
  passMark: async (job) => contractPassMark(await readActiveSurfaceContract(job.runMode), job.subjectSurfaceId, job.dimensionIds[0]!),
};

/** The judge speaks Anthropic's shape; this puts it on an open lens client, on the job's own surface. */
function judgeOn(client: any, job: JudgeJob) {
  let handle: any;
  return {
    reportOutcome: (outcome: unknown): Promise<string> => handle.reportOutcome(outcome),
    messages: {
      create: async (p: any) => {
        handle = await client.messages.create({
          surfaceId: job.judgeSurfaceId,
          systemOverride: String(p.system ?? ''),
          messages: toCanonicalMessages(p.messages),
          correlationId: job.correlationId,
          tools: p.tools, toolChoice: p.tool_choice, maxOutputTokens: p.max_tokens,
          vendorOptions: { thinking: p.thinking },
        });
        const lr = handle?.result?.result ?? handle?.result;
        if (lr?.ok === false) throw new Error(`lens call not ok: ${JSON.stringify(lr.error ?? {}).slice(0, 200)}`);
        if (lr?.stopReason === 'refusal') throw new Error(`the judge's model refused: ${lr.rawResponse?.stop_details?.category ?? 'no reason given'}`);
        return {
          content: fromCanonicalContent(Array.isArray(lr?.content) ? lr.content : []),
          usage: { input_tokens: lr?.tokens?.input ?? 0, output_tokens: lr?.tokens?.output ?? 0 },
          model: handle?.result?.record?.light?.servedModel ?? lr?.servedModel ?? '',
        };
      },
    },
  };
}

/** Score one job and commit its verdict. Throws on any failure, so the job retries. */
export async function runJudgeJob(job: JudgeJob, deps: JudgeWorkerDeps = LIVE): Promise<{ verdictEventId: string; score: number }> {
  const mark = await deps.passMark(job);   // a contract with no threshold throws before any model work
  const client = await deps.open(job);
  let eventId = '';
  let score = 0;
  try {
    const judge = judgeOn(client, job);
    const r = await runQualityJudge(job.rubric, job.surfaceSystem, job.surfaceInput, job.output, judge, job.groundingFacts);
    if (!r.ok || typeof r.score !== 'number') throw new Error(r.error ?? 'judge returned no score');
    score = r.score;
    eventId = await judge.reportOutcome(verdictOutcome(job, { ...r, score }, mark));
  } catch (err) {
    await closeLensClient(client);
    throw err;
  }
  // Under `dual`, reportOutcome resolves once the event is queued, so the flush is where a refusal shows.
  if (await closeLensClient(client) === false) throw new Error(`the lens did not store verdict ${eventId}`);
  return { verdictEventId: eventId, score };
}
