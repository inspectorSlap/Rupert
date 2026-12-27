import { createHash, randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type DocumentReference, type DocumentData, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { getDb } from '../lib/runtime';
import { COLLECTIONS } from '../lib/types';
import {
  describeJudgeImages, extractJudgeContext, JUDGE_IMAGE_RETENTION_MS, stageJudgeContext, stageJudgeImageCleanup, stageJudgeImages, type StoredImage,
} from './images';
import { judgeJobId, type JudgeJobInput, type StoredJudgeJob } from './job';

export const JUDGE_TIMEOUT_S = 120;
export const JUDGE_MAX_ATTEMPTS = 5;
const JUDGE_MAX_REDISPATCHES = 5;
const PREPARATION_GRACE_MS = 120_000;
const DISPATCH_GRACE_MS = 90_000;
const FAILURE_BACKOFF_MS = 30_000;
const JOB_RECORD_TTL_MS = 7 * 86_400_000;
const SWEEP_LIMIT = 50;

// Eager ESM import; caught so loading this module can't fail where dynamic import isn't available.
const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const typesModule: Promise<any> = esmImport('@holonograph/types-public').catch(err => ({ loadError: err }));
const jobs = (db: Firestore) => db.collection(COLLECTIONS.judgeJobs);
const timestamp = (ms: number) => Timestamp.fromMillis(ms);

function millis(value: unknown): number | undefined {
  return value instanceof Timestamp ? value.toMillis() : undefined;
}

function deadline(data: DocumentData): number {
  const current = millis(data.recoveryDeadline);
  if (current !== undefined) return current;
  const queued = millis(data.queuedAt);
  if (queued !== undefined) return queued + JUDGE_IMAGE_RETENTION_MS;
  // Older active jobs had a seven-day TTL from enqueue but one-day image retention.
  const ttl = millis(data.expireAt);
  return ttl === undefined ? 0 : ttl - JOB_RECORD_TTL_MS + JUDGE_IMAGE_RETENTION_MS;
}

function preparationHash(input: JudgeJobInput, manifest: ReturnType<typeof describeJudgeImages>): string {
  return createHash('sha256').update(JSON.stringify([
    input.subjectEventId, input.subjectSurfaceId, input.judgeSurfaceId, input.dimensionIds, input.kind,
    input.correlationId, input.runMode, input.rubric, input.surfaceSystem, input.surfaceInput,
    input.output, input.groundingFacts, manifest,
  ])).digest('hex');
}

export async function enqueueJudgeJob(
  input: JudgeJobInput, images: StoredImage[], loadTypes: () => Promise<any> = () => typesModule,
): Promise<void> {
  const db = getDb();
  const id = judgeJobId(input.subjectEventId, input.judgeSurfaceId);
  const ref = jobs(db).doc(id);
  const manifest = describeJudgeImages(images);
  const inputHash = preparationHash(input, manifest);
  const types = await loadTypes();
  if (types.loadError) throw types.loadError;
  const proposedId = types.newEventId();
  const started = Date.now();

  // This first durable receipt contains no prompt or image bytes. If writing
  // evidence subsequently fails, the obligation survives and can be retired.
  const verdictId = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    if (snapshot.exists) {
      const row = snapshot.data()!;
      if (row.status === 'preparing' && row.inputHash === inputHash) return row.verdictEventId as string;
      return null;
    }
    const recoveryDeadline = timestamp(started + JUDGE_IMAGE_RETENTION_MS);
    tx.set(ref, {
      status: 'preparing', attempts: 0, dispatchGeneration: 0, dispatchRetries: 0,
      kind: input.kind, subjectEventId: input.subjectEventId, subjectSurfaceId: input.subjectSurfaceId,
      judgeSurfaceId: input.judgeSurfaceId, dimensionIds: input.dimensionIds,
      verdictEventId: proposedId, imageCount: images.length, imageManifest: manifest, inputHash,
      contextStored: true, recoveryDeadline, nextActionAt: timestamp(started + PREPARATION_GRACE_MS),
      expireAt: timestamp(started + JOB_RECORD_TTL_MS),
    });
    return proposedId as string;
  });
  if (!verdictId) return;

  // All evidence and the queue transition commit together, below Firestore's
  // transaction size limit. A failed commit leaves no partial image writes.
  await db.runTransaction(async tx => {
    const prep = (await tx.get(ref)).data();
    if (!prep || prep.status !== 'preparing' || prep.inputHash !== inputHash || prep.verdictEventId !== verdictId) return;
    const now = Date.now();
    if (now >= (millis(prep.nextActionAt) ?? 0) || now >= deadline(prep)) return;
    stageJudgeContext(tx, db, id, verdictId, extractJudgeContext(input), prep.recoveryDeadline);
    stageJudgeImages(tx, db, id, verdictId, images, prep.recoveryDeadline);
    tx.update(ref, {
      correlationId: input.correlationId, runMode: input.runMode,
      status: 'queued', queuedAt: timestamp(now), dispatchGeneration: 1,
      nextActionAt: timestamp(now + DISPATCH_GRACE_MS), inputHash: FieldValue.delete(),
    });
  });
}

export interface JudgeClaim extends StoredJudgeJob {
  attemptId: string;
  dispatchGeneration: number;
}

export async function claimJudgeJob(id: string, generation: number, clockMs?: number): Promise<JudgeClaim | null> {
  const db = getDb();
  const ref = jobs(db).doc(id);
  const attemptId = randomUUID();
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    const nowMs = clockMs ?? Date.now();
    if (!row || row.status !== 'queued' || (row.dispatchGeneration ?? 0) !== generation ||
        (row.attempts ?? 0) >= JUDGE_MAX_ATTEMPTS || nowMs >= deadline(row)) return null;
    const attempts = (row.attempts ?? 0) + 1;
    const recoveryDeadline = timestamp(deadline(row));
    const leaseUntil = timestamp(Math.min(nowMs + JUDGE_TIMEOUT_S * 1000, recoveryDeadline.toMillis()));
    tx.update(ref, {
      status: 'running', attempts, attemptId, leaseUntil, dispatchGeneration: generation,
      nextActionAt: leaseUntil, recoveryDeadline, ...(row.contextStored ? {} : { expireAt: recoveryDeadline }),
    });
    return { ...(row as StoredJudgeJob), status: 'running', attempts, attemptId, dispatchGeneration: generation };
  });
}

function owns(row: DocumentData | undefined, attemptId: string, nowMs: number): row is DocumentData {
  return !!row && row.status === 'running' && row.attemptId === attemptId &&
    nowMs < (millis(row.leaseUntil) ?? 0) && nowMs < deadline(row);
}

export async function hasJudgeOwnership(id: string, attemptId: string, clockMs?: number): Promise<boolean> {
  const row = (await jobs(getDb()).doc(id).get()).data();
  return owns(row, attemptId, clockMs ?? Date.now());
}

type Outcome = { ok: true; verdictEventId: string; score: number } | { ok: false; error: string; permanent?: boolean };

async function terminal(
  tx: Transaction, db: Firestore, ref: DocumentReference, row: DocumentData,
  nowMs: number, outcome: { status: 'done'; score: number; error: null } | { status: 'abandoned'; error: string },
): Promise<void> {
  await stageJudgeImageCleanup(tx, db, ref.id, row.verdictEventId, row.imageManifest, row.contextStored);
  const del = FieldValue.delete();
  tx.update(ref, {
    ...outcome, settledAt: timestamp(nowMs), expireAt: timestamp(nowMs + JOB_RECORD_TTL_MS),
    nextActionAt: del, attemptId: del, leaseUntil: del, imageManifest: del, inputHash: del,
    rubric: del, surfaceSystem: del, surfaceInput: del, output: del, groundingFacts: del,
  });
}

export async function settleJudgeJob(id: string, attemptId: string, outcome: Outcome, clockMs?: number): Promise<boolean> {
  const db = getDb();
  const ref = jobs(db).doc(id);
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    const nowMs = clockMs ?? Date.now();
    if (!owns(row, attemptId, nowMs)) return false;
    if (outcome.ok) {
      if (row.verdictEventId !== outcome.verdictEventId) throw new Error('Judge verdict identity mismatch.');
      await terminal(tx, db, ref, row, nowMs, { status: 'done', score: outcome.score, error: null });
    } else if (outcome.permanent || row.attempts >= JUDGE_MAX_ATTEMPTS) {
      await terminal(tx, db, ref, row, nowMs, { status: 'abandoned', error: outcome.error.slice(0, 500) });
    } else {
      const del = FieldValue.delete();
      tx.update(ref, {
        status: 'failed', error: outcome.error.slice(0, 500), failedAt: timestamp(nowMs),
        nextActionAt: timestamp(Math.min(nowMs + FAILURE_BACKOFF_MS, deadline(row))), attemptId: del, leaseUntil: del,
      });
    }
    return true;
  });
}

interface RetryState {
  status?: string;
  attempts?: number;
  dispatchRetries?: number;
  leaseUntilMs?: number;
  nextActionAtMs?: number;
  recoveryDeadlineMs?: number;
}

export function retryAction(job: RetryState, nowMs: number): 'requeue' | 'give-up' | 'leave' {
  if (job.status !== 'preparing' && job.status !== 'queued' && job.status !== 'failed' && job.status !== 'running') return 'leave';
  if (job.recoveryDeadlineMs !== undefined && nowMs >= job.recoveryDeadlineMs) return 'give-up';
  if (job.nextActionAtMs !== undefined && nowMs < job.nextActionAtMs) return 'leave';
  if (job.status === 'running' && job.leaseUntilMs !== undefined && nowMs < job.leaseUntilMs) return 'leave';
  if (job.status === 'preparing' || (job.attempts ?? 0) >= JUDGE_MAX_ATTEMPTS ||
      (job.status === 'queued' && (job.dispatchRetries ?? 0) >= JUDGE_MAX_REDISPATCHES)) return 'give-up';
  return 'requeue';
}

/** Process bounded due work; the transaction rechecks the latest owner and deadlines. */
export async function sweepJudgeJobs(nowMs: number): Promise<{ requeued: number; gaveUp: number }> {
  const db = getDb();
  const col = jobs(db);
  const [due, legacy] = await Promise.all([
    col.where('nextActionAt', '<=', timestamp(nowMs)).limit(SWEEP_LIMIT).get(),
    col.where('status', 'in', ['queued', 'running', 'failed']).limit(SWEEP_LIMIT).get(),
  ]);
  const refs = new Map(due.docs.map(doc => [doc.id, doc.ref]));
  for (const doc of legacy.docs) if (doc.get('nextActionAt') === undefined) refs.set(doc.id, doc.ref);
  let requeued = 0;
  let gaveUp = 0;
  for (const ref of refs.values()) {
    const action = await db.runTransaction(async tx => {
      const row = (await tx.get(ref)).data();
      if (!row) return 'leave';
      const expires = deadline(row);
      const result = retryAction({
        status: row.status, attempts: row.attempts, dispatchRetries: row.dispatchRetries,
        leaseUntilMs: millis(row.leaseUntil), recoveryDeadlineMs: expires,
        nextActionAtMs: millis(row.nextActionAt) ?? (
          row.status === 'queued' ? (millis(row.queuedAt) ?? nowMs - DISPATCH_GRACE_MS) + DISPATCH_GRACE_MS : undefined
        ),
      }, nowMs);
      if (result === 'requeue') {
        const recoveryDeadline = timestamp(expires);
        tx.update(ref, {
          status: 'queued', queuedAt: timestamp(nowMs), recoveryDeadline,
          ...(row.contextStored ? {} : { expireAt: recoveryDeadline }),
          dispatchGeneration: (row.dispatchGeneration ?? 0) + 1,
          dispatchRetries: (row.dispatchRetries ?? 0) + (row.status === 'queued' ? 1 : 0),
          nextActionAt: timestamp(Math.min(nowMs + DISPATCH_GRACE_MS, expires)),
          attemptId: FieldValue.delete(), leaseUntil: FieldValue.delete(),
        });
      } else if (result === 'give-up') {
        const error = row.status === 'preparing' ? 'Judge evidence preparation did not complete.' :
          nowMs >= expires ? 'Judge evidence recovery deadline expired.' :
          row.status === 'queued' && (row.attempts ?? 0) < JUDGE_MAX_ATTEMPTS ? 'Judge dispatch retry budget exhausted.' :
          'Judge scoring attempt budget exhausted.';
        await terminal(tx, db, ref, row, nowMs, { status: 'abandoned', error });
      }
      return result;
    });
    if (action === 'requeue') requeued++;
    if (action === 'give-up') gaveUp++;
  }
  if (requeued || gaveUp) logger.warn('judge queue: retry sweep', { requeued, gaveUp });
  return { requeued, gaveUp };
}
