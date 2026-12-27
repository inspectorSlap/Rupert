import { db, admin } from '../firestore/admin';

export type NeedleType =
  | 'important-meeting'
  | 'big-email'
  | 'commitment-dropped'
  | 'buried-request';

export type ResolutionState =
  | 'unresolved'
  | 'ticketed'
  | 'forwarded'
  | 'replied-resolving'
  | 'other'
  | 'n/a';

export type FindingStatus = 'open' | 'confirmed' | 'dismissed' | 'promoted' | 'auto-resolved';

export type Severity = 'low' | 'medium' | 'high';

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

  selectionReason:  string;
  correlationId?:   string;
  links?:           { thread?: string; ticket?: string; event?: string };

  dedupKey:         string;

  status:           FindingStatus;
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

export async function findingStats(): Promise<Record<FindingStatus, number>> {
  const snap = await db.collection(ATTENTION_FINDINGS_COLLECTION).get();
  const out = { open: 0, confirmed: 0, dismissed: 0, promoted: 0, 'auto-resolved': 0 } as Record<FindingStatus, number>;
  for (const d of snap.docs) { const s = d.get('status') as FindingStatus; if (s in out) out[s]++; }
  return out;
}
