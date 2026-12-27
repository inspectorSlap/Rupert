// ─── The judge worker: score a job on the lens, then commit the verdict ─────────────────────────
// Life's judges/worker.ts, for Otto. The call runs on the judge's own surface under
// Otto's token, so the lens observes the served model and the verdict shares the subject's sourceId.
// There is no fallback: a verdict that can't reach the lens has nowhere to land, so a failure throws and
// the sweep retries the job.

import { getDb } from '../lib/runtime';
import { closeLensClient, fromCanonicalContent, loadLensClient, openLensClient, readActiveSurfaceContract, toCanonicalMessages } from '../swarm/lens-call';
import { extractJudgeContext, loadJudgeContext, loadJudgeImages, type StoredImage } from './images';
import { contractPassMark, verdictOutcome, type JudgeJob, type StoredJudgeJob } from './job';
import { JUDGE_MODEL_ANTHROPIC, runLifeQualityJudge } from './skin-judge';

export interface MediatedJudge {
  client: any;                                       // Anthropic-shaped .messages.create
  report: (outcome: unknown) => Promise<string>;     // reportOutcome on the call that scored, then the flush
  close?: () => Promise<unknown>;                    // flushes the lens client on a path that never reports
}

export interface ScoredVerdict { score: number; outcome: unknown }

export interface JudgeWorkerDeps {
  judge: (job: JudgeJob) => Promise<MediatedJudge>;
  images: (job: JudgeJob, jobId: string) => Promise<StoredImage[]>;
  passMark: (job: JudgeJob) => Promise<number>;
  score: (job: JudgeJob, client: any, images: StoredImage[], mark: number) => Promise<ScoredVerdict>;
}

/** The subject dimension's pass threshold, read from the contract the lens serves, once per job (no
 *  cache). An unreadable contract or a missing threshold throws, so the job retries. */
export async function contractPassMarkFor(job: JudgeJob): Promise<number> {
  const contract = await readActiveSurfaceContract(job.runMode);
  return contractPassMark(contract, job.subjectSurfaceId, job.dimensionIds[0]);
}

/** The judge's call on its own surface. `client` is a lens client (tests pass one built with a local trace
 *  receiver); live, it is built here with both channels (see lens-call.ts). */
export async function mediatedJudge(job: JudgeJob, lightSourceIdOverride?: string, lens?: any): Promise<MediatedJudge> {
  const client = lens ?? await openLensClient(await loadLensClient(), { runMode: job.runMode, correlationId: job.correlationId, model: JUDGE_MODEL_ANTHROPIC });
  let handle: any;
  return {
    client: {
      messages: {
        create: async (p: any) => {
          let lr: any;
          try {
            handle = await client.messages.create({
              surfaceId: job.judgeSurfaceId,
              systemOverride: String(p.system ?? ''),
              messages: toCanonicalMessages(p.messages),
              correlationId: job.correlationId,
              ...(lightSourceIdOverride ? { lightSourceIdOverride } : {}),
              ...(p.tools ? { tools: p.tools } : {}),
              ...(p.tool_choice ? { toolChoice: p.tool_choice } : {}),
              ...(typeof p.max_tokens === 'number' ? { maxOutputTokens: p.max_tokens } : {}),
            });
            lr = handle?.result?.result ?? handle?.result;
            if (lr?.ok === false) throw new Error(`lens call not ok: ${JSON.stringify(lr.error ?? {}).slice(0, 200)}`);
          } catch (err) {
            await closeLensClient(client);   // the job throws and the sweep retries; flush what this client holds first
            throw err;
          }
          return {
            content: fromCanonicalContent(Array.isArray(lr?.content) ? lr.content : []),
            usage: { input_tokens: lr?.tokens?.input ?? 0, output_tokens: lr?.tokens?.output ?? 0 },
            model: handle?.result?.record?.light?.servedModel ?? lr?.servedModel ?? '',
          };
        },
      },
    },
    // The verdict's event leaves on both channels before the job is marked done. A verdict the lens didn't
    // store fails the job, so the sweep retries it (under `dual`, reportOutcome resolves once the event is
    // queued, so the flush is where a refusal shows).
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

/** Run the job's judge and shape its verdict. Throws when it yields no score, so the job retries. */
export async function scoreJudgeJob(job: JudgeJob, client: any, images: StoredImage[], mark: number): Promise<ScoredVerdict> {
  const result = await runLifeQualityJudge(job.rubric, job.surfaceSystem, job.surfaceInput, job.output, client, job.groundingFacts, images);
  if (!result.ok || typeof result.score !== 'number') throw new Error(result.error ?? 'judge returned no score');
  return { score: result.score, outcome: verdictOutcome(job, result, mark) };
}

const LIVE: JudgeWorkerDeps = {
  judge: (job) => mediatedJudge(job),
  images: (job, jobId) => loadJudgeImages(getDb(), jobId, job.imageCount, job.verdictEventId, job.imageManifest),
  passMark: contractPassMarkFor,
  score: scoreJudgeJob,
};

/** Score one job and commit its verdict. Throws on any failure, so the job retries. */
export async function runJudgeJob(
  job: StoredJudgeJob, jobId: string, deps: JudgeWorkerDeps = LIVE, assertOwnership?: () => Promise<void>,
): Promise<{ verdictEventId: string; score: number }> {
  const context = job.contextStored
    ? await loadJudgeContext(getDb(), jobId, job.verdictEventId)
    : extractJudgeContext(job);
  const ready = { ...job, ...context };
  const images = await deps.images(ready, jobId); // Missing evidence throws before any model work.
  const mark = await deps.passMark(ready);        // So does a contract with no threshold for the dimension.
  await assertOwnership?.();
  const { client, report, close } = await deps.judge(ready);
  let scored: ScoredVerdict;
  try {
    await assertOwnership?.();
    scored = await deps.score(ready, client, images, mark);
    await assertOwnership?.();
  } catch (err) {
    await close?.();   // no verdict to report: shut the client down before the job throws
    throw err;
  }
  return { verdictEventId: await report(scored.outcome), score: scored.score };
}
