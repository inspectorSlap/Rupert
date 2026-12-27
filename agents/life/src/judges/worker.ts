// Scores one job on the judge's own surface and records the verdict. A verdict that can't reach the lens has nowhere to
// land, so any failure throws and the tick retries the job.
import { openJudgeClient, publishedContract, toAnthropicContent, toCanonicalMessages } from '../platform/providers';
import { contractPassMark, verdictOutcome, type JudgeJob } from './job';
import { runQualityJudge } from './quality';

export interface JudgeWorkerDeps {
  open: (job: JudgeJob) => Promise<any>;
  passMark: (job: JudgeJob) => Promise<number>;
}

const LIVE: JudgeWorkerDeps = {
  open: openJudgeClient,
  passMark: async (job) => contractPassMark(await publishedContract(job.runMode), job.subjectSurfaceId, job.dimensionIds[0]!),
};

export async function runJudgeJob(job: JudgeJob, deps: JudgeWorkerDeps = LIVE): Promise<{ score: number }> {
  const mark = await deps.passMark(job);   // a contract with no pass mark throws before any model work
  const client = await deps.open(job);
  try {
    let handle: any;
    const messages = {
      create: async (p: any) => {
        handle = await client.messages.create({
          surfaceId: job.judgeSurfaceId,
          systemOverride: String(p.system ?? ''),
          messages: toCanonicalMessages(p),
          correlationId: job.correlationId,
          tools: p.tools, toolChoice: p.tool_choice, maxOutputTokens: p.max_tokens,
        });
        const lr = handle?.result?.result ?? handle?.result;
        if (lr?.ok === false) throw new Error(`lens call not ok: ${JSON.stringify(lr.error ?? {}).slice(0, 200)}`);
        return {
          content: toAnthropicContent(Array.isArray(lr?.content) ? lr.content : []),
          usage: { input_tokens: lr?.tokens?.input ?? 0, output_tokens: lr?.tokens?.output ?? 0 },
          model: lr?.servedModel ?? '',
        };
      },
    };
    const r = await runQualityJudge(job.rubric, job.surfaceSystem, job.surfaceInput, job.output, { messages }, job.groundingFacts);
    if (!r.ok || typeof r.score !== 'number') throw new Error(r.error ?? 'judge returned no score');
    await handle.reportOutcome(verdictOutcome(job, { ...r, score: r.score }, mark));
    return { score: r.score };
  } finally {
    await client.shutdown?.();
  }
}
