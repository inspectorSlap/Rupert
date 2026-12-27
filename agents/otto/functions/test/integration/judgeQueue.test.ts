import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { getDb } from '../../src/lib/runtime';
import { COLLECTIONS } from '../../src/lib/types';
import { JUDGE_IMAGE_RETENTION_MS, loadJudgeImages, type StoredImage } from '../../src/judges/images';
import { judgeJobId, type JudgeJobInput } from '../../src/judges/job';
import { claimJudgeJob, enqueueJudgeJob, hasJudgeOwnership, settleJudgeJob, sweepJudgeJobs } from '../../src/judges/queue';

const PROJECT = 'demo-otto';
const db = () => getDb();
const scene: JudgeJobInput = {
  kind: 'quality', judgeSurfaceId: 'fixture.judge', dimensionIds: ['d1'], rubric: 'Sensitive rubric',
  subjectEventId: 'evt-subject', subjectSurfaceId: 'fixture.subject', correlationId: 'c1', runMode: 'test',
  surfaceSystem: 'Sensitive system', surfaceInput: 'Sensitive input', output: 'Sensitive output', groundingFacts: 'Sensitive grounding',
};
const image = (data: string = 'QUJD'): StoredImage => ({ type: 'image', source: { type: 'base64', media_type: 'image/webp', data } });
const jobs = () => db().collection(COLLECTIONS.judgeJobs);
const contextRef = (jobId: string, verdictId: string) =>
  db().collection(COLLECTIONS.judgeImages).doc(`${jobId}__${verdictId}__context`);
const images = (jobId: string) => db().collection(COLLECTIONS.judgeImages).where('jobId', '==', jobId);
const payloadFields = ['rubric', 'surfaceSystem', 'surfaceInput', 'output', 'groundingFacts'];

beforeEach(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(host ?? '')) throw new Error('Judge queue tests require a loopback Firestore emulator.');
  await fetch(`http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
});

async function enqueue(label: string, stored: StoredImage[] = [image()], verdict = `evt-${label}`) {
  const input = { ...scene, subjectEventId: `evt-${label}-subject` };
  await enqueueJudgeJob(input, stored, async () => ({ newEventId: () => verdict }));
  return jobs().doc(judgeJobId(input.subjectEventId, input.judgeSurfaceId));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(res => { resolve = res; });
  return { resolve, promise };
}

describe('immutable preparation and image evidence', () => {
  it('round-trips a chunked image and keeps sensitive evidence on its own short TTL', async () => {
    const data = 'QUJD'.repeat(600_000);
    const ref = await enqueue('chunked', [image(data)]);
    const row = (await ref.get()).data()!;
    const chunks = await images(ref.id).get();
    expect(chunks.size).toBe(3);
    expect(chunks.docs.every(d => d.get('expireAt') instanceof Timestamp && d.get('expireAt').isEqual(row.recoveryDeadline))).toBe(true);
    expect(row.recoveryDeadline.toMillis() - Date.now()).toBeLessThanOrEqual(JUDGE_IMAGE_RETENTION_MS);
    expect(row.expireAt.toMillis() - row.recoveryDeadline.toMillis()).toBe(6 * JUDGE_IMAGE_RETENTION_MS);
    const context = (await contextRef(ref.id, row.verdictEventId).get()).data()!;
    expect(context.expireAt.isEqual(row.recoveryDeadline)).toBe(true);
    expect(context.context.rubric).toBe(scene.rubric);
    expect(payloadFields.every(field => row[field] === undefined)).toBe(true);
    await expect(loadJudgeImages(db(), ref.id, 1, row.verdictEventId, row.imageManifest)).resolves.toEqual([image(data)]);
    await chunks.docs.find(doc => doc.get('chunk') === 1)!.ref.delete();
    await expect(loadJudgeImages(db(), ref.id, 1, row.verdictEventId, row.imageManifest)).rejects.toThrow('incomplete');
  });

  it('keeps durable preparation if the evidence transaction rolls back, then abandons it at the prep deadline', async () => {
    const run = db().runTransaction.bind(db());
    const spy = vi.spyOn(db(), 'runTransaction')
      .mockImplementationOnce((callback) => run(callback))
      .mockImplementationOnce((callback) => run(async tx => {
        await callback(tx);
        throw new Error('fixture interrupted prior to evidence transaction commit');
      }));
    try {
      await expect(enqueue('interrupted')).rejects.toThrow('fixture interrupted');
    } finally {
      spy.mockRestore();
    }
    const ref = jobs().doc(judgeJobId('evt-interrupted-subject', scene.judgeSurfaceId));
    const prep = (await ref.get()).data()!;
    expect(prep).toMatchObject({ status: 'preparing', verdictEventId: 'evt-interrupted', attempts: 0 });
    expect(payloadFields.every(field => prep[field] === undefined)).toBe(true);
    expect((await contextRef(ref.id, prep.verdictEventId).get()).exists).toBe(false);
    expect((await images(ref.id).get()).empty).toBe(true);
    expect(await sweepJudgeJobs(prep.nextActionAt.toMillis())).toEqual({ requeued: 0, gaveUp: 1 });
    const terminal = (await ref.get()).data()!;
    expect(terminal).toMatchObject({ status: 'abandoned', error: 'Judge evidence preparation did not complete.' });
    expect(terminal.imageManifest).toBeUndefined();
    expect((await images(ref.id).get()).empty).toBe(true);
  });

  it('resumes only matching preparation and duplicate enqueues do not change queued or terminal identity', async () => {
    const run = db().runTransaction.bind(db());
    const spy = vi.spyOn(db(), 'runTransaction')
      .mockImplementationOnce((callback) => run(callback))
      .mockRejectedValueOnce(new Error('evidence transaction unavailable'));
    try { await expect(enqueue('duplicate')).rejects.toThrow('unavailable'); }
    finally { spy.mockRestore(); }
    const ref = await enqueue('duplicate', [image('Rk9P')], 'different-ignored');
    expect((await ref.get()).get('status')).toBe('preparing');
    await enqueue('duplicate', [image()], 'unused-proposed-id');
    await enqueue('duplicate', [image('Rk9P')], 'conflicting-but-ignored');
    const queued = (await ref.get()).data()!;
    expect(queued).toMatchObject({ status: 'queued', verdictEventId: 'evt-duplicate', attempts: 0, dispatchGeneration: 1 });
    expect(await loadJudgeImages(db(), ref.id, 1, queued.verdictEventId, queued.imageManifest)).toEqual([image()]);
    const owner = (await claimJudgeJob(ref.id, 1))!;
    await settleJudgeJob(ref.id, owner.attemptId, { ok: true, verdictEventId: owner.verdictEventId, score: 8 });
    await enqueue('duplicate', [image()], 'no-reset');
    expect((await ref.get()).data()).toMatchObject({ status: 'done', verdictEventId: 'evt-duplicate', score: 8, attempts: 1 });
    expect((await images(ref.id).get()).empty).toBe(true);
    expect((await contextRef(ref.id, owner.verdictEventId).get()).exists).toBe(false);
  });
});

describe('transactional judge ownership', () => {
  it('claims once, fences an old owner and dispatch generation, and preserves current evidence', async () => {
    const ref = await enqueue('claim');
    const now = Date.now();
    const attempts = await Promise.all([claimJudgeJob(ref.id, 1, now), claimJudgeJob(ref.id, 1, now)]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const previous = attempts.find(claim => claim)!;
    const expired = (await ref.get()).get('leaseUntil').toMillis();
    expect(await hasJudgeOwnership(ref.id, previous.attemptId, expired)).toBe(false);
    expect(await sweepJudgeJobs(expired)).toEqual({ requeued: 1, gaveUp: 0 });
    expect(await claimJudgeJob(ref.id, 1, expired)).toBeNull();
    const current = (await claimJudgeJob(ref.id, 2, expired))!;
    expect(current.attemptId).not.toBe(previous.attemptId);
    expect(await settleJudgeJob(ref.id, previous.attemptId, { ok: false, permanent: true, error: 'late failure' }, expired)).toBe(false);
    expect(await settleJudgeJob(ref.id, previous.attemptId, { ok: true, verdictEventId: previous.verdictEventId, score: 3 }, expired)).toBe(false);
    expect((await images(ref.id).get()).size).toBe(1);
    expect((await ref.get()).data()).toMatchObject({ status: 'running', attemptId: current.attemptId, attempts: 2 });

    expect(await settleJudgeJob(ref.id, current.attemptId, { ok: true, verdictEventId: current.verdictEventId, score: 8 }, expired)).toBe(true);
    const done = (await ref.get()).data()!;
    expect(done).toMatchObject({ status: 'done', score: 8, error: null, verdictEventId: previous.verdictEventId });
    expect(payloadFields.every(field => done[field] === undefined)).toBe(true);
    expect((await images(ref.id).get()).empty).toBe(true);
  });

  it.each(['completed', 'renewed'] as const)('does not let an outdated sweep reset a %s job', async (transition) => {
    const ref = await enqueue('sweep-race');
    const now = Date.now();
    const previous = (await claimJudgeJob(ref.id, 1, now))!;
    const expired = (await ref.get()).get('leaseUntil').toMillis();
    const barrier = deferred();
    const reached = deferred();
    const run = db().runTransaction.bind(db());
    const spy = vi.spyOn(db(), 'runTransaction').mockImplementationOnce(async (callback) => {
      reached.resolve();
      await barrier.promise;
      return run(callback);
    });
    const stale = sweepJudgeJobs(expired);
    try {
      await reached.promise;
      if (transition === 'completed') {
        expect(await settleJudgeJob(ref.id, previous.attemptId, { ok: true, verdictEventId: previous.verdictEventId, score: 7 }, now)).toBe(true);
      } else {
        expect(await sweepJudgeJobs(expired)).toEqual({ requeued: 1, gaveUp: 0 });
        expect(await claimJudgeJob(ref.id, 2, expired)).toBeTruthy();
      }
      const snapshot = (await ref.get()).data();
      barrier.resolve();
      expect(await stale).toEqual({ requeued: 0, gaveUp: 0 });
      expect((await ref.get()).data()).toEqual(snapshot);
      expect((await images(ref.id).get()).size).toBe(transition === 'completed' ? 0 : 1);
    } finally {
      barrier.resolve();
      spy.mockRestore();
    }
  });

  it('defers retryable failures and redacts expired work without touching other jobs', async () => {
    const ref = await enqueue('failed');
    const other = await enqueue('other');
    const now = Date.now();
    const claim = (await claimJudgeJob(ref.id, 1, now))!;
    expect(await settleJudgeJob(ref.id, claim.attemptId, { ok: false, error: 'transient' }, now)).toBe(true);
    const failed = (await ref.get()).data()!;
    expect(failed).toMatchObject({ status: 'failed', error: 'transient' });
    expect((await images(ref.id).get()).size).toBe(1);
    expect(await sweepJudgeJobs(failed.nextActionAt.toMillis() - 1)).toEqual({ requeued: 0, gaveUp: 0 });
    expect(await sweepJudgeJobs(failed.nextActionAt.toMillis())).toEqual({ requeued: 1, gaveUp: 0 });

    // Force only this job due at its own evidence deadline.
    await other.update({ nextActionAt: Timestamp.fromMillis(failed.recoveryDeadline.toMillis() + 1) });
    expect(await sweepJudgeJobs(failed.recoveryDeadline.toMillis())).toEqual({ requeued: 0, gaveUp: 1 });
    const terminal = (await ref.get()).data()!;
    expect(terminal).toMatchObject({ status: 'abandoned', error: 'Judge evidence recovery deadline expired.' });
    expect(payloadFields.every(field => terminal[field] === undefined)).toBe(true);
    expect(await claimJudgeJob(ref.id, 2, failed.recoveryDeadline.toMillis())).toBeNull();
    expect((await images(ref.id).get()).empty).toBe(true);
    expect((await images(other.id).get()).size).toBe(1);
  });

  it('recovers abandoned metadata even if the short-lived context was already deleted', async () => {
    const ref = await enqueue('expired-context');
    const active = (await ref.get()).data()!;
    const expired = active.recoveryDeadline.toMillis();
    await contextRef(ref.id, active.verdictEventId).delete();
    expect(active.expireAt.toMillis()).toBeGreaterThan(expired);
    expect(await claimJudgeJob(ref.id, 1, expired)).toBeNull();
    expect(await sweepJudgeJobs(expired)).toEqual({ requeued: 0, gaveUp: 1 });
    const done = (await ref.get()).data()!;
    expect(done).toMatchObject({ status: 'abandoned', verdictEventId: active.verdictEventId,
      error: 'Judge evidence recovery deadline expired.' });
    expect(payloadFields.every(field => done[field] === undefined)).toBe(true);
    expect((await images(ref.id).get()).empty).toBe(true);
  });

  it('migrates a legacy queued job without extending its original image eligibility', async () => {
    const created = Date.now() - 180_000;
    const ref = jobs().doc('legacy');
    await ref.set({
      ...scene, status: 'queued', attempts: 0, imageCount: 1, verdictEventId: 'evt-legacy',
      queuedAt: Timestamp.fromMillis(created), expireAt: Timestamp.fromMillis(created + 7 * JUDGE_IMAGE_RETENTION_MS),
    });
    await db().collection(COLLECTIONS.judgeImages).doc('legacy__0__0').set({
      jobId: 'legacy', image: 0, chunks: 1, chunk: 0, mediaType: 'image/webp', data: 'QUJD',
    });
    const now = Date.now();
    expect(await sweepJudgeJobs(now)).toEqual({ requeued: 1, gaveUp: 0 });
    const row = (await ref.get()).data()!;
    expect(row.recoveryDeadline.toMillis()).toBe(created + JUDGE_IMAGE_RETENTION_MS);
    const claim = (await claimJudgeJob(ref.id, 1, now))!;
    expect(await loadJudgeImages(db(), ref.id, 1, claim.verdictEventId, claim.imageManifest)).toEqual([image()]);
    expect(await settleJudgeJob(ref.id, claim.attemptId, { ok: true, verdictEventId: claim.verdictEventId, score: 6 }, now)).toBe(true);
    expect((await images(ref.id).get()).empty).toBe(true);
  });
});
