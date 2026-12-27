// ─── The judge queue: the write is the dispatch, the schedule only retries ──────────────────────
// Ported from RupertLife functions/src/judges/queue.ts. A job holds a copy of the prompt and the output; a settled job
// drops that copy, and every job expires by Firestore TTL (firestore.indexes.json).
import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { COL } from '../firestore/collections';
import { getDb } from '../platform/runtime';
import { judgeJobId, retryAction, type JudgeJob, type JudgeJobInput } from './job';

export const JUDGE_TIMEOUT_S = 120;
export const JUDGE_MAX_ATTEMPTS = 5;
const DISPATCH_GRACE_MS = 5 * 60_000;
const JOB_TTL_DAYS = 7;
const MAX_PROMPT_CHARS = 300_000;   // a Firestore document holds 1 MiB; the judge reads far less than this

const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const typesModule: Promise<any> = esmImport('@holonograph/types-public').catch((err) => ({ loadError: err }));
async function mintEventId(): Promise<string> {
  const types = await typesModule;
  if (types.loadError) throw types.loadError;
  return types.newEventId();
}

const jobs = () => getDb().collection(COL.judge_jobs);

/** Queue one verdict. A second call for the same subject and judge changes nothing. */
export async function enqueueJudgeJob(input: JudgeJobInput, newEventId: () => Promise<string> = mintEventId): Promise<void> {
  const ref = jobs().doc(judgeJobId(input.subjectEventId, input.judgeSurfaceId));
  const verdictEventId = await newEventId();
  await getDb().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return;
    tx.set(ref, {
      ...JSON.parse(JSON.stringify(input)),   // Firestore rejects undefined
      surfaceSystem: input.surfaceSystem.slice(0, MAX_PROMPT_CHARS),
      surfaceInput: input.surfaceInput.slice(0, MAX_PROMPT_CHARS),
      verdictEventId, status: 'queued', attempts: 0, queuedAt: Timestamp.now(),
      expireAt: Timestamp.fromMillis(Date.now() + JOB_TTL_DAYS * 86_400_000),
    });
  });
}

export interface JudgeClaim extends JudgeJob { attemptId: string }

/** Claim a queued job (queued → running, attempts + 1, a lease). Null if another worker got it. */
export async function claimJudgeJob(id: string): Promise<JudgeClaim | null> {
  const ref = jobs().doc(id);
  const attemptId = randomUUID();
  return getDb().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || s.get('status') !== 'queued') return null;
    const attempts = ((s.get('attempts') as number | undefined) ?? 0) + 1;
    tx.update(ref, { status: 'running', attempts, attemptId, leaseUntil: Timestamp.fromMillis(Date.now() + JUDGE_TIMEOUT_S * 1000) });
    return { ...(s.data() as JudgeJob), attempts, attemptId };
  });
}

/** Settle the attempt that still owns the job; false when a later attempt does. */
export async function settleJudgeJob(
  id: string, attemptId: string, outcome: { ok: true; score: number } | { ok: false; error: string },
): Promise<boolean> {
  const ref = jobs().doc(id);
  const del = FieldValue.delete();
  return getDb().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (s.get('status') !== 'running' || s.get('attemptId') !== attemptId) return false;
    tx.update(ref, outcome.ok
      ? { status: 'done', score: outcome.score, error: null, settledAt: Timestamp.now(), rubric: del, surfaceSystem: del, surfaceInput: del, output: del, groundingFacts: del }
      : { status: 'failed', error: outcome.error.slice(0, 500), failedAt: Timestamp.now() });
    return true;
  });
}

const decide = (s: FirebaseFirestore.DocumentSnapshot, nowMs: number) => retryAction({
  status: s.get('status'), attempts: s.get('attempts'),
  leaseUntilMs: s.get('leaseUntil')?.toMillis?.() ?? null, queuedAtMs: s.get('queuedAt')?.toMillis?.() ?? null,
}, nowMs, JUDGE_MAX_ATTEMPTS, DISPATCH_GRACE_MS);

/** The schedule's sweep: retry failed, dead or undispatched jobs with attempts left; give up on the rest, loudly. A job
 *  given up on leaves this query, so what stays in it is unfinished work, read a page at a time. */
export async function sweepJudgeJobs(nowMs = Date.now()): Promise<{ requeued: number; gaveUp: number }> {
  const unfinished = jobs().where('status', 'in', ['queued', 'failed', 'running']).limit(100);
  let requeued = 0, gaveUp = 0;
  for (let page = await unfinished.get(); !page.empty; page = await unfinished.startAfter(page.docs[page.size - 1]).get()) {
    for (const d of page.docs) {
      if (decide(d, nowMs) === 'leave') continue;
      const action = await getDb().runTransaction(async (tx) => {
        const s = await tx.get(d.ref);
        const a = decide(s, nowMs);
        if (a === 'requeue') tx.update(d.ref, { status: 'queued', queuedAt: Timestamp.fromMillis(nowMs) });
        if (a === 'give-up') tx.update(d.ref, { status: 'gave-up', ...(s.get('status') === 'running' ? { error: `worker did not finish within ${JUDGE_TIMEOUT_S}s on attempt ${JUDGE_MAX_ATTEMPTS}` } : {}) });
        return a;
      });
      if (action === 'requeue') requeued++;
      if (action === 'give-up') gaveUp++;
    }
  }
  if (requeued || gaveUp) logger.warn('judge queue: retry sweep', { requeued, gaveUp });
  return { requeued, gaveUp };
}
