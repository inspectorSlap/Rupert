import { createHash, randomUUID } from 'node:crypto';
import { admin, db } from './admin';
import { writeDraftRecord, type NewEmailDraft } from './db';
import { DIRECT_RELEASE_FIELD } from '../clickup/direct-release';
import type { Meaning } from '../clickup/statuses';
import { CLAIM_TTL_MS } from '../utils/constants';

const LEASE_MS = 10 * 60_000;
const RETRY_MS = 5 * 60_000;
const UNLINKED_RETRY_MS = 30 * 60_000;
const UNLINKED_HORIZON_MS = 6 * 60 * 60_000;

export interface CompletionDraftJob {
  taskId: string;
  taskName: string;
  messageId: string | null;
  urgencyTier?: 'low' | 'medium' | 'high';
  suggestedMode?: string;
  triggerStatus: string;
  /** What the status means on its list, when a person has said. */
  statusMeaning?: Meaning;
  isDirectRelease: boolean;
  receipt?: { taskUrl: string };
}

export interface ReceiptDraftInput {
  messageId: string;
  taskId: string;
  taskName: string;
  taskUrl: string;
  urgencyTier?: CompletionDraftJob['urgencyTier'];
  suggestedMode?: string;
}

type StoredJob = Omit<CompletionDraftJob, 'isDirectRelease'> & Record<string, unknown>;

function storedJob({ isDirectRelease, ...job }: CompletionDraftJob): StoredJob {
  return { ...job, [DIRECT_RELEASE_FIELD]: isDirectRelease };
}

function jobFromStore(stored: StoredJob | undefined): CompletionDraftJob {
  const job = { ...stored };
  const isDirectRelease = job[DIRECT_RELEASE_FIELD];
  delete job[DIRECT_RELEASE_FIELD];
  return { ...job, isDirectRelease } as CompletionDraftJob;
}

interface Claim {
  key: string;
  owner: string;
  state: 'pending' | 'unlinked-expired' | 'preparing' | 'delivering' | 'completed' | 'uncertain';
  leaseUntil: number;
  job?: StoredJob;
  draftRecordId?: string;
  nextCompletionRunAt?: number;
  nextLinkedCompletionRunAt?: number;
  unlinkedSince?: number;
  operatorRecord?: NewEmailDraft;
}

const reviewRecordId = (key: string) => 'completion-' + createHash('sha256').update(key).digest('hex');
const claimRef = (key: string) => db.collection('operationClaims').doc(`draft__${key.replace(/[/\\]/g, '_')}`);

/** The email a ticket came from. One made from a transcript has a stand-in where its email would be (transcript/push.ts). */
export const linkedEmail = (messageId: string | null | undefined): string | null =>
  messageId && !messageId.startsWith('transcript_') ? messageId : null;

export function completionDraftKey(taskId: string, triggerStatus: string): string {
  return `${taskId}_${triggerStatus.toLowerCase().replace(/\s+/g, '_')}`;
}

export function draftJobKey(job: Pick<CompletionDraftJob, 'taskId' | 'triggerStatus' | 'receipt' | 'messageId'>): string {
  return job.receipt && job.messageId
    ? 'receipt-' + createHash('sha256').update(job.messageId).digest('hex')
    : completionDraftKey(job.taskId, job.triggerStatus);
}

function linkedSchedule(at: number) {
  return { nextLinkedCompletionRunAt: at, nextCompletionRunAt: admin.firestore.FieldValue.delete() };
}

function clearSchedule() {
  return {
    nextLinkedCompletionRunAt: admin.firestore.FieldValue.delete(),
    nextCompletionRunAt: admin.firestore.FieldValue.delete(),
  };
}

export async function enqueueCompletionDraft(tx: FirebaseFirestore.Transaction, job: CompletionDraftJob): Promise<boolean> {
  const key = draftJobKey(job);
  const ref = claimRef(key);
  if ((await tx.get(ref)).exists) return false;
  const now = Date.now();
  if (!job.receipt && await normalizeLegacyClaim(tx, ref, job.taskId, key)) return false;
  tx.set(ref, {
    namespace: 'draft', key, state: 'pending', job: storedJob(job),
    ...(job.messageId ? { nextLinkedCompletionRunAt: now } : { nextCompletionRunAt: now, unlinkedSince: now }),
  });
  return true;
}

export function enqueueReceiptDraft(input: ReceiptDraftInput): Promise<boolean> {
  const { taskUrl, suggestedMode, urgencyTier, ...required } = input;
  return db.runTransaction(tx => enqueueCompletionDraft(tx, {
    ...required, receipt: { taskUrl }, triggerStatus: 'receipt_ack', isDirectRelease: false,
    ...(suggestedMode ? { suggestedMode } : {}),
    ...(urgencyTier ? { urgencyTier } : {}),
  }));
}

/** The job in a claim that was just written, or null for any other claim. */
export const newDraftJob = (claim: Record<string, unknown> | undefined): CompletionDraftJob | null =>
  claim?.['namespace'] === 'draft' && claim['state'] === 'pending' && claim['job'] ? jobFromStore(claim['job'] as StoredJob) : null;

export async function dueCompletionDrafts(): Promise<CompletionDraftJob[]> {
  const now = Date.now();
  const rows = await Promise.all(['nextLinkedCompletionRunAt', 'nextCompletionRunAt'].map(field =>
    db.collection('operationClaims').where(field, '<=', now).limit(8).get()));
  return [...new Map(rows.flatMap(query => query.docs.map(doc => [doc.id, jobFromStore(doc.get('job'))] as const))).values()];
}

export async function deferUnlinkedCompletionDraft(job: CompletionDraftJob): Promise<void> {
  const ref = claimRef(draftJobKey(job));
  await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() as Claim | undefined;
    const now = Date.now();
    if (current?.state !== 'pending' && !(current?.state === 'preparing' && current.leaseUntil <= now)) return;
    if ((current.nextLinkedCompletionRunAt ?? current.nextCompletionRunAt ?? 0) > now) return;
    const unlinkedSince = current.unlinkedSince ?? now;
    if (now - unlinkedSince >= UNLINKED_HORIZON_MS) {
      tx.update(ref, { state: 'unlinked-expired', expiresAt: new Date(now + CLAIM_TTL_MS), ...clearSchedule() });
    } else {
      tx.update(ref, { state: 'pending', unlinkedSince, ...clearSchedule(), nextCompletionRunAt: now + UNLINKED_RETRY_MS });
    }
  });
}

async function normalizeLegacyClaim(
  tx: FirebaseFirestore.Transaction,
  ref: FirebaseFirestore.DocumentReference,
  taskId: string,
  key: string,
): Promise<boolean> {
  const prefix = taskId + '_';
  const matchingTask = await tx.get(db.collection('operationClaims')
    .where('key', '>=', prefix).where('key', '<', taskId + '\u0060'));
  const alias = matchingTask.docs.find(doc => {
    const old = doc.data();
    return old.namespace === 'draft' && !old.state &&
      completionDraftKey(taskId, old.key.slice(prefix.length)) === key;
  });
  if (!alias) return false;
  tx.set(ref, { ...alias.data(), key });
  return true;
}

async function parkCompletionDraft(
  tx: FirebaseFirestore.Transaction,
  ref: FirebaseFirestore.DocumentReference,
  claim: Claim,
) {
  if (claim.operatorRecord) await writeDraftRecord(tx, claim.operatorRecord, reviewRecordId(claim.key));
  tx.update(ref, { state: 'uncertain', ...clearSchedule() });
}

export async function claimCompletionDraft(key: string, respectSchedule = false, taskId?: string) {
  const ref = claimRef(key);
  const owner = randomUUID();
  return db.runTransaction(async tx => {
    const now = Date.now();
    const existing = (await tx.get(ref)).data() as Claim | undefined;
    if (!existing && taskId && await normalizeLegacyClaim(tx, ref, taskId, key)) {
      return { state: 'already-claimed' } as const;
    }
    if (existing && existing.state !== 'unlinked-expired') {
      if (!existing.state) return { state: 'already-claimed' } as const;
      if (existing.state === 'completed' || existing.state === 'uncertain') return { state: existing.state } as const;
      if (respectSchedule && (existing.nextLinkedCompletionRunAt ?? existing.nextCompletionRunAt ?? 0) > now) {
        return { state: 'already-claimed' } as const;
      }
      if (existing.state !== 'pending' && existing.leaseUntil > now) return { state: 'already-claimed' } as const;
      if (existing.state === 'delivering') {
        await parkCompletionDraft(tx, ref, existing);
        return { state: 'uncertain', newlyUncertain: true } as const;
      }
    }

    tx.set(ref, {
      namespace: 'draft',
      key,
      owner,
      state: 'preparing',
      leaseUntil: now + LEASE_MS,
      claimedAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(existing?.job ? { job: existing.job, nextLinkedCompletionRunAt: now + LEASE_MS } : {}),
    });
    return { state: 'owned', owner } as const;
  });
}

export async function beginCompletionDelivery(
  key: string,
  owner: string,
  context?: { operatorRecord: NewEmailDraft; messageId: string },
): Promise<void> {
  const ref = claimRef(key);
  await db.runTransaction(async tx => {
    const claim = (await tx.get(ref)).data() as Claim | undefined;
    if (claim?.owner !== owner || claim.state !== 'preparing' || claim.leaseUntil <= Date.now()) {
      throw new Error('Completion draft preparation lease no longer owned');
    }
    const leaseUntil = Date.now() + LEASE_MS;
    tx.update(ref, {
      state: 'delivering',
      leaseUntil,
      ...(claim.job ? linkedSchedule(leaseUntil) : {}),
      ...(context ? { operatorRecord: context.operatorRecord } : {}),
      ...(claim.job && context ? { job: { ...claim.job, messageId: context.messageId } } : {}),
    });
  });
}

export async function abandonCompletionDraft(key: string, owner: string, safeToRetry: boolean) {
  const ref = claimRef(key);
  return db.runTransaction(async tx => {
    const claim = (await tx.get(ref)).data() as Claim | undefined;
    if (claim?.owner !== owner || !['preparing', 'delivering'].includes(claim.state)) return;
    if (safeToRetry && !claim.job) tx.delete(ref);
    else if (safeToRetry) tx.update(ref, {
      state: 'pending',
      ...linkedSchedule(Date.now() + RETRY_MS),
      operatorRecord: admin.firestore.FieldValue.delete(),
    });
    else await parkCompletionDraft(tx, ref, claim);
  });
}

export async function finishCompletionDraft(key: string, owner: string, record: NewEmailDraft) {
  const ref = claimRef(key);
  return db.runTransaction(async tx => {
    const claim = (await tx.get(ref)).data() as Claim | undefined;
    if (claim?.owner === owner && claim.state === 'completed' && claim.draftRecordId) return claim.draftRecordId;
    if (claim?.owner !== owner || !['delivering', 'uncertain'].includes(claim.state)) {
      throw new Error('Completion draft delivery lease no longer owned');
    }
    const localId = reviewRecordId(key);
    const draftRecordId = await writeDraftRecord(tx, record, localId);
    if (claim.state === 'uncertain' && draftRecordId !== localId) tx.delete(db.collection('emailDrafts').doc(localId));
    tx.update(ref, {
      state: 'completed',
      draftRecordId,
      delivery: record.delivery ?? 'draft',
      ...clearSchedule(),
      operatorRecord: admin.firestore.FieldValue.delete(),
    });
    return draftRecordId;
  });
}
