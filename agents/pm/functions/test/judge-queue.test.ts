import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({
  get db() { return fs.current.db; },
  get admin() { return fs.current.admin; },
}));
vi.mock('../src/platform/lens-types', async () => {
  const types = await import('@holonograph/types-public');
  return { loadLensTypes: async () => types };
});

import { fakeFirestore } from './helpers/fake-firestore';
import { JUDGE_JOBS, JUDGE_MAX_ATTEMPTS, JUDGE_TIMEOUT_S, claimJudgeJob, enqueueJudgeJob, settleJudgeJob, sweepJudgeJobs } from '../src/judges/queue';
import { dispatchJudgeJob } from '../src/judges/worker';
import { judgeJobId, type JudgeJob, type JudgeJobInput } from '../src/judges/job';

const INPUT: JudgeJobInput = {
  kind: 'chat', judgeSurfaceId: 'pm.gchat-chat.quality-v1', dimensionIds: ['chat_quality_judged'], rubric: 'R',
  subjectEventId: 'evt-subject', subjectSurfaceId: 'pm.gchat-chat-v1', correlationId: 'c1', runMode: 'production',
  surfaceSystem: 'S', surfaceInput: 'I', output: 'O', groundingFacts: '[FACTS]', claim: undefined,
};
const ID = judgeJobId(INPUT.subjectEventId, INPUT.judgeSurfaceId);
const job = () => fs.current.doc(JUDGE_JOBS, ID);

async function deliverWrites(run: (j: JudgeJob) => Promise<{ verdictEventId: string; score: number }>, from = { i: 0 }) {
  while (from.i < fs.current.writes.length) {
    const w = fs.current.writes[from.i++];
    await dispatchJudgeJob(w.id, w.before, w.after, run);
  }
}

beforeEach(() => { fs.current = fakeFirestore(); });

describe('enqueue', () => {
  it('writes a queued job with a verdict id the lens accepts, and an expiry', async () => {
    const before = Date.now();
    await enqueueJudgeJob(INPUT);
    expect(job()).toMatchObject({ status: 'queued', attempts: 0, subjectEventId: 'evt-subject', judgeSurfaceId: 'pm.gchat-chat.quality-v1', output: 'O' });
    expect(job().verdictEventId).toMatch(/^evt-/);
    const days = (job().expireAt.toMillis() - before) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });

  it('stores no undefined, which Firestore rejects', async () => {
    await enqueueJudgeJob(INPUT);
    expect(Object.values(job())).not.toContain(undefined);
    expect(job()).not.toHaveProperty('claim');
  });

  it('caps a prompt so the document fits, keeping both ends', async () => {
    await enqueueJudgeJob({ ...INPUT, surfaceInput: `HEAD${'x'.repeat(400_000)}TAIL` });
    expect(job().surfaceInput.length).toBeLessThan(310_000);
    expect(job().surfaceInput.startsWith('HEAD')).toBe(true);
    expect(job().surfaceInput.endsWith('TAIL')).toBe(true);
  });

  it('throws when the store refuses, so lensCall can log the lost verdict', async () => {
    fs.current.fail.next = new Error('firestore down');
    await expect(enqueueJudgeJob(INPUT)).rejects.toThrow('firestore down');
  });
});

describe('a job that scores', () => {
  it('runs once, keeps the score and drops its copy of the prompt', async () => {
    await enqueueJudgeJob(INPUT);
    const run = vi.fn(async (j: JudgeJob) => ({ verdictEventId: j.verdictEventId, score: 7 }));
    await deliverWrites(run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(job()).toMatchObject({ status: 'done', score: 7, attempts: 1, error: null });
    for (const field of ['rubric', 'surfaceSystem', 'surfaceInput', 'output', 'groundingFacts']) expect(job()).not.toHaveProperty(field);
  });

  it('dispatches once for a write the trigger delivers twice', async () => {
    await enqueueJudgeJob(INPUT);
    const w = fs.current.writes[0];
    const run = vi.fn(async (j: JudgeJob) => ({ verdictEventId: j.verdictEventId, score: 7 }));
    await dispatchJudgeJob(w.id, w.before, w.after, run);
    await dispatchJudgeJob(w.id, w.before, w.after, run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never dispatches off its own running or done writes', async () => {
    await enqueueJudgeJob(INPUT);
    const run = vi.fn(async (j: JudgeJob) => ({ verdictEventId: j.verdictEventId, score: 7 }));
    await deliverWrites(run);
    expect(fs.current.writes.map((w: any) => w.after.status)).toEqual(['queued', 'running', 'done']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('lets only one of two workers claim it', async () => {
    await enqueueJudgeJob(INPUT);
    expect(await claimJudgeJob(ID)).toMatchObject({ attempts: 1, verdictEventId: job().verdictEventId });
    expect(await claimJudgeJob(ID)).toBeNull();
  });

  it('gives a claim a lease as long as the worker\'s timeout', async () => {
    await enqueueJudgeJob(INPUT);
    const before = Date.now();
    await claimJudgeJob(ID);
    const lease = job().leaseUntil.toMillis() - before;
    expect(lease).toBeGreaterThanOrEqual(JUDGE_TIMEOUT_S * 1000);
    expect(lease).toBeLessThan((JUDGE_TIMEOUT_S + 5) * 1000);
  });
});

describe('a job that keeps failing', () => {
  const failing = () => vi.fn(async (_j: JudgeJob): Promise<{ verdictEventId: string; score: number }> => { throw new Error('judge call not ok'); });

  async function runToExhaustion(run: ReturnType<typeof failing>) {
    const cursor = { i: 0 };
    await deliverWrites(run, cursor);
    for (let i = 0; i < JUDGE_MAX_ATTEMPTS + 3; i++) {
      await sweepJudgeJobs();
      await deliverWrites(run, cursor);
    }
  }

  it('keeps the same verdict event id on every attempt, so a retry can\'t land two verdicts', async () => {
    await enqueueJudgeJob(INPUT);
    const minted = job().verdictEventId;
    const run = failing();
    await runToExhaustion(run);
    expect(run.mock.calls.length).toBeGreaterThan(1);
    expect(new Set(run.mock.calls.map(([j]) => j.verdictEventId))).toEqual(new Set([minted]));
  });

  it('keeps its prompt for the retry', async () => {
    await enqueueJudgeJob(INPUT);
    const run = failing();
    await runToExhaustion(run);
    for (const [j] of run.mock.calls) expect(j).toMatchObject({ surfaceSystem: 'S', surfaceInput: 'I', output: 'O', rubric: 'R' });
  });

  it('gives up after exactly 5 attempts, and keeps the reason', async () => {
    await enqueueJudgeJob(INPUT);
    const run = failing();
    await runToExhaustion(run);
    expect(run.mock.calls.map(([j]) => j.attempts)).toEqual([1, 2, 3, 4, 5]);
    expect(job()).toMatchObject({ status: 'gave-up', attempts: 5, error: 'judge call not ok' });
    expect(await sweepJudgeJobs()).toEqual({ requeued: 0, gaveUp: 0 });
  });

  it('recovers when the lens comes back mid-retry, on the first verdict id', async () => {
    await enqueueJudgeJob(INPUT);
    const minted = job().verdictEventId;
    const cursor = { i: 0 };
    await deliverWrites(failing(), cursor);
    await sweepJudgeJobs();
    const healed = vi.fn(async (j: JudgeJob) => ({ verdictEventId: j.verdictEventId, score: 8 }));
    await deliverWrites(healed, cursor);
    expect(healed).toHaveBeenCalledTimes(1);
    expect(job()).toMatchObject({ status: 'done', score: 8, attempts: 2 });
    expect(healed.mock.calls[0][0].verdictEventId).toBe(minted);
  });

  it('caps a long error', async () => {
    await enqueueJudgeJob(INPUT);
    const { attemptId } = (await claimJudgeJob(ID))!;
    await settleJudgeJob(ID, attemptId, { ok: false, error: 'e'.repeat(2000) });
    expect(job().error).toHaveLength(500);
  });
});

describe('a worker that died mid-job', () => {
  const claimed = async (attempts: number) => {
    await enqueueJudgeJob(INPUT);
    job().attempts = attempts - 1;
    await claimJudgeJob(ID);
  };
  const pastLease = () => job().leaseUntil.toMillis() + 1;

  it('stays running while its lease holds', async () => {
    await claimed(1);
    expect(await sweepJudgeJobs(pastLease() - 2)).toEqual({ requeued: 0, gaveUp: 0 });
    expect(job().status).toBe('running');
  });

  it('is requeued past its lease, and that write dispatches it', async () => {
    await claimed(1);
    const seen = fs.current.writes.length;
    expect(await sweepJudgeJobs(pastLease())).toEqual({ requeued: 1, gaveUp: 0 });
    const run = vi.fn(async (j: JudgeJob) => ({ verdictEventId: j.verdictEventId, score: 7 }));
    await deliverWrites(run, { i: seen });
    expect(run).toHaveBeenCalledTimes(1);
    expect(job()).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('is given up on when that was its last attempt, loudly', async () => {
    await claimed(JUDGE_MAX_ATTEMPTS);
    expect(await sweepJudgeJobs(pastLease())).toEqual({ requeued: 0, gaveUp: 1 });
    expect(job().status).toBe('gave-up');
    expect(job().error).toContain(`attempt ${JUDGE_MAX_ATTEMPTS}`);
  });
});

describe('an attempt that outlived its lease', () => {
  const second = async () => {
    await enqueueJudgeJob(INPUT);
    const a = (await claimJudgeJob(ID))!;
    await sweepJudgeJobs(job().leaseUntil.toMillis() + 1);
    return { a, b: (await claimJudgeJob(ID))! };
  };
  const LATE = [['success', { ok: true, verdictEventId: 'v', score: 1 }], ['failure', { ok: false, error: 'late' }]] as const;

  it.each(LATE)('its late %s does not replace the later attempt\'s result', async (_name, outcome) => {
    const { a, b } = await second();
    expect(await settleJudgeJob(ID, b.attemptId, { ok: true, verdictEventId: b.verdictEventId, score: 8 })).toBe(true);
    expect(await settleJudgeJob(ID, a.attemptId, outcome)).toBe(false);
    expect(job()).toMatchObject({ status: 'done', score: 8, attempts: 2, error: null });
  });

  it.each(LATE)('its late %s does not end the later attempt while that runs', async (_name, outcome) => {
    const { a, b } = await second();
    expect(await settleJudgeJob(ID, a.attemptId, outcome)).toBe(false);
    expect(job()).toMatchObject({ status: 'running', attemptId: b.attemptId, output: 'O' });
  });
});

describe('the sweep', () => {
  it('leaves a job that settled after the sweep read it', async () => {
    await enqueueJudgeJob(INPUT);
    const claim = (await claimJudgeJob(ID))!;
    const real = fs.current.db.collection;
    let settled = false;
    const settleOnceRead = (q: any): any => ({
      ...q,
      where: (...a: any[]) => settleOnceRead(q.where(...a)), limit: (n: number) => settleOnceRead(q.limit(n)), startAfter: (d: any) => settleOnceRead(q.startAfter(d)),
      get: async () => {
        const read = await q.get();
        if (!settled) { settled = true; await settleJudgeJob(ID, claim.attemptId, { ok: true, verdictEventId: claim.verdictEventId, score: 8 }); }
        return read;
      },
    });
    fs.current.db.collection = (name: string) => settleOnceRead(real(name));
    expect(await sweepJudgeJobs(job().leaseUntil.toMillis() + 1)).toEqual({ requeued: 0, gaveUp: 0 });
    expect(job()).toMatchObject({ status: 'done', score: 8 });
  });

  it('starts a queued job again when its first dispatch was lost', async () => {
    await enqueueJudgeJob(INPUT);
    const cursor = { i: fs.current.writes.length };
    expect(await sweepJudgeJobs(Date.now() + 60_000)).toEqual({ requeued: 0, gaveUp: 0 });
    expect(await sweepJudgeJobs(Date.now() + 6 * 60_000)).toEqual({ requeued: 1, gaveUp: 0 });
    await deliverWrites(async (j) => ({ verdictEventId: j.verdictEventId, score: 7 }), cursor);
    expect(job()).toMatchObject({ status: 'done', attempts: 1 });
  });

  it('reads past more than a page of jobs out of attempts, once', async () => {
    for (let i = 0; i < 150; i++) fs.current.seed(JUDGE_JOBS, `a-${i}`, { status: 'failed', attempts: JUDGE_MAX_ATTEMPTS, error: 'lens down' });
    fs.current.seed(JUDGE_JOBS, 'z', { status: 'failed', attempts: 1 });
    expect(await sweepJudgeJobs()).toEqual({ requeued: 1, gaveUp: 150 });
    expect(fs.current.doc(JUDGE_JOBS, 'z').status).toBe('queued');
    expect(fs.current.doc(JUDGE_JOBS, 'a-0')).toEqual({ status: 'gave-up', attempts: JUDGE_MAX_ATTEMPTS, error: 'lens down' });
    expect(await sweepJudgeJobs()).toEqual({ requeued: 0, gaveUp: 0 });
  });
});

it('the attempt cap is the 5 the design names', () => {
  expect(JUDGE_MAX_ATTEMPTS).toBe(5);
});
