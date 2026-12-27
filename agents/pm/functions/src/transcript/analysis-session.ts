import { createHash, randomUUID } from 'node:crypto';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import type { TranscriptAnalysis } from './processor';

const MAX_ANALYSIS_BYTES = 750_000;
const REVIEW_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const FORCE_GENERATION_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

type ReviewRecord = {
  operator?: string;
  analysis?: string;
  sessionId?: string;
  expiresAt?: Timestamp;
};
type AnalysisResult = TranscriptAnalysis & { sessionId: string; expiresAtMs: number };

function expiresAtMs(row: ReviewRecord): number | undefined {
  return row.expiresAt?.toMillis();
}

function decoded(row: ReviewRecord | undefined, sessionId: string, now: number): AnalysisResult | null {
  if (!row?.analysis) return null;
  const expiry = expiresAtMs(row);
  if (expiry === undefined || expiry <= now) return null;
  return { ...JSON.parse(row.analysis), sessionId, expiresAtMs: expiry };
}

export async function getOrCreateTranscriptAnalysis(
  operator: string,
  text: string,
  clickupListIds: string[],
  analyze: () => Promise<TranscriptAnalysis>,
  forceGeneration?: string,
): Promise<AnalysisResult> {
  const normalized = text.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').trim().normalize('NFC');
  const listIds = [...new Set(clickupListIds.map(id => id.trim()).filter(Boolean))].sort();
  const scope = hash([operator, normalized, listIds]);
  const collection = getFirestore().collection('transcriptAnalyses');
  const pointer = collection.doc(`cache_${scope}`);
  const requestPointer = forceGeneration ? collection.doc(`force_${hash([scope, forceGeneration.toLowerCase()])}`) : pointer;
  const storedId = ((await requestPointer.get()).data() as ReviewRecord | undefined)?.sessionId;
  if (storedId) {
    const stored = (await collection.doc(storedId).get()).data() as ReviewRecord | undefined;
    const found = decoded(stored, storedId, Date.now());
    if (found) return found;
    if (forceGeneration && stored) throw new HttpsError('failed-precondition', 'This analysis has expired. Start a fresh analysis.');
  }

  const analyzed = await analyze();
  const encoded = JSON.stringify({
    ...analyzed,
    recommended: analyzed.recommended.map((item, i) => ({ ...item, id: `recommended-${i}` })),
    nearMiss: analyzed.nearMiss.map((item, i) => ({ ...item, id: `near-miss-${i}` })),
  });
  if (Buffer.byteLength(encoded) > MAX_ANALYSIS_BYTES) {
    throw new HttpsError('resource-exhausted', 'The extracted review is too large. Analyze a shorter section.');
  }
  const db = getFirestore();
  const sessionId = hash([scope, randomUUID()]);
  const session = collection.doc(sessionId);
  return db.runTransaction(async tx => {
    const now = Date.now();
    const currentPointer = (await tx.get(requestPointer)).data() as ReviewRecord | undefined;
    const candidate = currentPointer?.sessionId;
    if (candidate) {
      const row = (await tx.get(collection.doc(candidate))).data() as ReviewRecord | undefined;
      const winner = decoded(row, candidate, now);
      if (winner) return winner;
      if (forceGeneration && row) throw new HttpsError('failed-precondition', 'This analysis has expired. Start a fresh analysis.');
    }
    const expiresAt = Timestamp.fromMillis(now + REVIEW_TTL_MS);
    const row = { operator, analysis: encoded, expiresAt };
    tx.set(session, row);
    tx.set(pointer, { sessionId, expiresAt });
    if (forceGeneration) tx.set(requestPointer, { sessionId, expiresAt });
    return decoded(row, sessionId, now)!;
  });
}

export async function verifyTranscriptItems(db: FirebaseFirestore.Firestore, operator: string, sessionId: string, itemIds: string[]) {
  const ref = db.collection('transcriptAnalyses').doc(sessionId);
  const review = (await ref.get()).data() as ReviewRecord | undefined;
  if (review && review.operator !== operator) {
    throw new HttpsError('invalid-argument', 'Reopen a saved transcript analysis before pushing.');
  }
  const expiry = review ? expiresAtMs(review) : undefined;
  const expired = expiry !== undefined && expiry <= Date.now();
  if (!review?.analysis || expired) {
    const started = await Promise.all(itemIds.map(async itemId => {
      const opId = hash([operator, sessionId, itemId]);
      const op = (await db.collection('transcriptPushOperations').doc(opId).get()).data();
      return op?.sessionId === sessionId && op.itemId === itemId &&
        (op.phase === 'creating' || op.phase === 'held' || (op.task?.taskId && ['saved', 'complete'].includes(op.phase)));
    }));
    if (started.every(Boolean)) return false;
    throw new HttpsError(expired ? 'failed-precondition' : 'invalid-argument',
      'This review is unavailable or expired. Analyze the transcript again before submitting new tasks.');
  }
  const analysis = JSON.parse(review.analysis) as TranscriptAnalysis;
  const allowed = new Set([...analysis.recommended, ...analysis.nearMiss].map(item => item.id));
  if (itemIds.some(id => !allowed.has(id))) throw new HttpsError('invalid-argument', 'The submission contains an item outside this transcript review.');
  if (expiry === undefined) {
    await db.runTransaction(async tx => {
      const legacy = (await tx.get(ref)).data() as ReviewRecord | undefined;
      if (legacy?.operator === operator && expiresAtMs(legacy) === undefined) {
        tx.set(ref, { ...legacy, expiresAt: Timestamp.fromMillis(Date.now() + REVIEW_TTL_MS) });
      }
    });
  }
  return true;
}
