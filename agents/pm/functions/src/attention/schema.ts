import { db, admin } from '../firestore/admin';

export type NeedleType =
  | 'important-meeting'
  | 'big-email'
  | 'commitment-dropped'
  | 'buried-request';

export const LABELS: Record<NeedleType, string> = {
  'important-meeting': 'Meeting', 'big-email': 'Big email', 'commitment-dropped': 'Dropped ball', 'buried-request': 'Buried request',
};

export type ResolutionState =
  | 'unresolved'
  | 'ticketed'
  | 'forwarded'
  | 'replied-resolving'
  | 'other'
  | 'n/a';

export type FindingStatus = 'open' | 'confirmed' | 'dismissed' | 'promoted' | 'auto-resolved';

export type Severity = 'low' | 'medium' | 'high';

/** What PM found when he checked an email the operator sent against this item, and left the item open. */
export interface SentCheck { messageId: string; at: number; to: string; subject: string; reason: string }
const SENT_CHECKS_KEPT = 20;

export interface AttentionFinding {
  id?:              string;
  detectorId:       string;
  needleType:       NeedleType;
  severity:         Severity;
  confidence:       number;

  threadId?:        string;
  messageId?:       string;
  eventId?:         string;
  taskId?:          string;
  subject?:         string;
  brandId?:         string;
  senderEmail?:     string;
  when?:            string | null;

  evidence:         string;
  category?:        string;

  expected?:        string;
  resolutionState:  ResolutionState;
  resolutionDetail?: string;

  sentChecks?:      SentCheck[];

  selectionReason:  string;
  correlationId?:   string;
  links?:           { thread?: string; ticket?: string; event?: string };

  dedupKey:         string;

  status:           FindingStatus;
  reviewedAt?:      admin.firestore.Timestamp;
  detectedAt:       admin.firestore.Timestamp;
  lastSeenAt:       admin.firestore.Timestamp;
  windowDate:       string;
}

export type NewFinding = Omit<AttentionFinding, 'id' | 'status' | 'detectedAt' | 'lastSeenAt'>;

export interface AttentionItem {
  findingId:       string;
  needleType:      NeedleType;
  severity:        Severity;
  confidence:      number;
  subject?:        string;
  senderEmail?:    string;
  brandId?:        string;
  when?:           string | null;
  evidence:        string;
  category?:       string;
  resolutionState: ResolutionState;
  links?:          { thread?: string; ticket?: string; event?: string };
  detectedAt:      string;
}

export interface AttentionReport {
  computedAt:       string;
  windowDate:       string;
  lookaheadDays:    number;
  upcomingMeetings: AttentionItem[];
  bigEmails:        AttentionItem[];
  droppedBalls:     AttentionItem[];
  counts:           { meetings: number; bigEmails: number; droppedBalls: number };
  error:            string | null;
}

const ATTENTION_FINDINGS_COLLECTION = 'attentionFindings';
const ATTENTION_SEEN_COLLECTION     = 'attentionSeen';

export interface SeenRecord { detectorId: string; verdict: 'needle' | 'not'; seenAt: admin.firestore.Timestamp; }

export async function wasSeen(dedupKey: string): Promise<boolean> {
  return (await seenVerdict(dedupKey)) !== null;
}

export async function seenVerdict(dedupKey: string): Promise<SeenRecord['verdict'] | null> {
  const doc = await db.collection(ATTENTION_SEEN_COLLECTION).doc(seenDocId(dedupKey)).get();
  return doc.exists ? (doc.get('verdict') as SeenRecord['verdict']) : null;
}

export async function findingExists(dedupKey: string): Promise<boolean> {
  return !(await db.collection(ATTENTION_FINDINGS_COLLECTION).where('dedupKey', '==', dedupKey).limit(1).get()).empty;
}

export async function markSeen(dedupKey: string, verdict: 'needle' | 'not'): Promise<void> {
  await db.collection(ATTENTION_SEEN_COLLECTION).doc(seenDocId(dedupKey)).set({
    detectorId: dedupKey.split(':')[0] ?? 'unknown',
    verdict,
    seenAt: admin.firestore.Timestamp.now(),
  } satisfies SeenRecord, { merge: true });
}

const seenDocId = (dedupKey: string): string => dedupKey.replace(/\//g, '_');

export async function upsertAttentionFinding(f: NewFinding): Promise<{ id: string; created: boolean }> {
  const now  = admin.firestore.Timestamp.now();
  const prior = await db.collection(ATTENTION_FINDINGS_COLLECTION).where('dedupKey', '==', f.dedupKey).limit(1).get();
  if (!prior.empty) {
    const doc = prior.docs[0];
    const status = doc.get('status') as FindingStatus;
    // PM closed it by himself, and the client has written since: it is a new one in the same thread. What the operator closed stays closed.
    if (status === 'auto-resolved' && f.messageId && f.messageId !== doc.get('messageId')) {
      const fields = Object.fromEntries(Object.entries(f).filter(([, value]) => value !== undefined));
      await doc.ref.set({ ...fields, sentChecks: [], status: 'open', detectedAt: now, lastSeenAt: now }, { merge: true });
      return { id: doc.id, created: true };
    }
    if (status === 'open') {
      await doc.ref.set({
        lastSeenAt:       now,
        confidence:       f.confidence,
        evidence:         f.evidence,
        resolutionState:  f.resolutionState,
        resolutionDetail: f.resolutionDetail ?? null,
        severity:         f.severity,
      }, { merge: true });
    }
    return { id: doc.id, created: false };
  }
  const fields = Object.fromEntries(Object.entries(f).filter(([, value]) => value !== undefined));
  const ref = await db.collection(ATTENTION_FINDINGS_COLLECTION).add({ ...fields, status: 'open', detectedAt: now, lastSeenAt: now });
  return { id: ref.id, created: true };
}

export async function readOpenFindings(): Promise<AttentionFinding[]> {
  const snap = await db.collection(ATTENTION_FINDINGS_COLLECTION).where('status', '==', 'open').get();
  return snap.docs
    .map(d => ({ id: d.id, ...(d.data() as Omit<AttentionFinding, 'id'>) }))
    .sort((a, b) => b.detectedAt.toMillis() - a.detectedAt.toMillis());
}

export async function setFindingStatus(id: string, status: FindingStatus): Promise<void> {
  await db.collection(ATTENTION_FINDINGS_COLLECTION).doc(id).set({ status, reviewedAt: admin.firestore.Timestamp.now() }, { merge: true });
}

/** The operator's own word on an item. False when there is no such item. */
export async function reviewFinding(id: string, status: FindingStatus): Promise<AttentionFinding | null> {
  const ref = db.collection(ATTENTION_FINDINGS_COLLECTION).doc(id);
  const doc = await ref.get();
  if (!doc.exists) return null;
  await setFindingStatus(id, status);
  return { id, ...(doc.data() as Omit<AttentionFinding, 'id'>), status };
}

/** Closes an open item because of an email the operator sent. False when it isn't open any more. */
export async function settleFinding(id: string, messageId: string, reason: string): Promise<boolean> {
  const ref = db.collection(ATTENTION_FINDINGS_COLLECTION).doc(id);
  return db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).get('status') !== 'open') return false;
    tx.set(ref, { status: 'auto-resolved', resolutionState: 'replied-resolving', resolutionDetail: reason, settledBy: messageId,
      reviewedAt: admin.firestore.Timestamp.now() }, { merge: true });
    return true;
  });
}

/** Keeps, on an open item, why an email the operator sent didn't settle it. */
export async function noteSentCheck(id: string, check: SentCheck): Promise<void> {
  const ref = db.collection(ATTENTION_FINDINGS_COLLECTION).doc(id);
  await db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    if (doc.get('status') !== 'open') return;
    const kept = ((doc.get('sentChecks') as SentCheck[] | undefined) ?? []).filter((c) => c.messageId !== check.messageId);
    tx.set(ref, { sentChecks: [...kept, check].slice(-SENT_CHECKS_KEPT) }, { merge: true });
  });
}

/** What was closed lately, by the operator or by PM, newest first. */
export async function readClosedFindings(sinceMs: number): Promise<AttentionFinding[]> {
  const snap = await db.collection(ATTENTION_FINDINGS_COLLECTION).where('reviewedAt', '>=', admin.firestore.Timestamp.fromMillis(sinceMs)).get();
  return snap.docs
    .map(d => ({ id: d.id, ...(d.data() as Omit<AttentionFinding, 'id'>) }))
    .filter(f => f.status !== 'open')
    .sort((a, b) => b.reviewedAt!.toMillis() - a.reviewedAt!.toMillis());
}

export async function findingStats(): Promise<Record<FindingStatus, number>> {
  const snap = await db.collection(ATTENTION_FINDINGS_COLLECTION).get();
  const out = { open: 0, confirmed: 0, dismissed: 0, promoted: 0, 'auto-resolved': 0 } as Record<FindingStatus, number>;
  for (const d of snap.docs) { const s = d.get('status') as FindingStatus; if (s in out) out[s]++; }
  return out;
}
