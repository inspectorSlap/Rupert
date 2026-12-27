import { createHash } from 'node:crypto';
import type { Firestore, Timestamp, Transaction } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../lib/types';
import type { JudgeContext } from './job';

const CHUNK_CHARS = 900_000;
const MAX_EVIDENCE_CHARS = 7_200_000;
export const MAX_JUDGE_IMAGE_CHUNKS = 8;
export const JUDGE_IMAGE_RETENTION_MS = 86_400_000;
export const JUDGE_IMAGE_TTL_FIELD = 'expireAt';

export interface StoredImage {
  type: 'image';
  source: { type: 'base64'; media_type: string; data: string };
}

export interface JudgeImageManifest {
  chunks: number;
  mediaType: string;
  digest: string;
}

interface ImageRow {
  image: number;
  chunk: number;
  chunks: number;
  mediaType: string;
  data: string;
}

export class JudgeEvidenceError extends Error {}

export function chunkBase64(data: string, size = CHUNK_CHARS): string[] {
  const out: string[] = [];
  for (let i = 0; i < data.length; i += size) out.push(data.slice(i, i + size));
  return out.length ? out : [''];
}

function digest(data: string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function describeJudgeImages(images: StoredImage[]): JudgeImageManifest[] {
  let characters = 0;
  let chunks = 0;
  if (images.length > MAX_JUDGE_IMAGE_CHUNKS) throw new JudgeEvidenceError('Judge image budget exceeded.');
  return images.map(img => {
    const { data, media_type: mediaType } = img.source;
    const count = Math.ceil(data.length / CHUNK_CHARS);
    characters += data.length;
    chunks += count;
    if (!count || characters > MAX_EVIDENCE_CHARS || chunks > MAX_JUDGE_IMAGE_CHUNKS ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(mediaType)) {
      throw new JudgeEvidenceError('Judge image evidence is empty, unsupported, or oversized.');
    }
    return { chunks: count, mediaType, digest: digest(data) };
  });
}

export function joinChunks(rows: ImageRow[], imageCount: number, manifest?: JudgeImageManifest[]): StoredImage[] {
  if ((manifest && manifest.length !== imageCount) ||
      rows.some(row => !Number.isSafeInteger(row.image) || row.image < 0 || row.image >= imageCount)) {
    throw new JudgeEvidenceError('Unexpected judge image evidence.');
  }
  const images: StoredImage[] = [];
  for (let i = 0; i < imageCount; i++) {
    const parts = rows.filter(row => row.image === i).sort((a, b) => a.chunk - b.chunk);
    const count = manifest?.[i].chunks ?? parts[0]?.chunks;
    if (!count || parts.length !== count ||
        parts.some((row, index) => row.chunk !== index || row.chunks !== count || row.mediaType !== parts[0].mediaType)) {
      throw new JudgeEvidenceError(`judge image ${i} incomplete (${parts.length} of ${count ?? '?'} chunks)`);
    }
    const data = parts.map(part => part.data).join('');
    const mediaType = parts[0].mediaType;
    if (manifest && (manifest[i].mediaType !== mediaType || manifest[i].digest !== digest(data))) {
      throw new JudgeEvidenceError(`judge image ${i} failed its integrity check`);
    }
    images.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
  }
  return images;
}

function imageRef(db: Firestore, jobId: string, evidenceId: string, image: number, chunk: number) {
  return db.collection(COLLECTIONS.judgeImages).doc(`${jobId}__${evidenceId}__${image}__${chunk}`);
}

function contextRef(db: Firestore, jobId: string, evidenceId: string) {
  return db.collection(COLLECTIONS.judgeImages).doc(`${jobId}__${evidenceId}__context`);
}

export function extractJudgeContext(input: Partial<JudgeContext>): JudgeContext {
  const { rubric, surfaceSystem, surfaceInput, output, groundingFacts } = input;
  if (typeof rubric !== 'string' || typeof surfaceSystem !== 'string' || typeof surfaceInput !== 'string' ||
      typeof output !== 'string' || typeof groundingFacts !== 'string') {
    throw new JudgeEvidenceError('Judge context is missing or incomplete.');
  }
  return { rubric, surfaceSystem, surfaceInput, output, groundingFacts };
}

/** Use the existing private evidence collection and TTL without indexing context as an image chunk. */
export function stageJudgeContext(
  tx: Transaction, db: Firestore, jobId: string, evidenceId: string, context: JudgeContext, expireAt: Timestamp,
): void {
  tx.set(contextRef(db, jobId, evidenceId), { evidenceId, kind: 'judge-context', context, expireAt });
}

export async function loadJudgeContext(db: Firestore, jobId: string, evidenceId: string): Promise<JudgeContext> {
  const row = (await contextRef(db, jobId, evidenceId).get()).data();
  if (!row || row.evidenceId !== evidenceId || row.kind !== 'judge-context' || !row.context) {
    throw new JudgeEvidenceError('Judge context is missing or incomplete.');
  }
  return extractJudgeContext(row.context);
}

export function stageJudgeImages(
  tx: Transaction, db: Firestore, jobId: string, evidenceId: string, images: StoredImage[], expireAt: Timestamp,
): void {
  for (const [image, img] of images.entries()) {
    const parts = chunkBase64(img.source.data);
    for (const [chunk, data] of parts.entries()) {
      tx.set(imageRef(db, jobId, evidenceId, image, chunk), {
        jobId, evidenceId, image, chunk, chunks: parts.length, mediaType: img.source.media_type, data, expireAt,
      });
    }
  }
}

function imageRefs(db: Firestore, jobId: string, evidenceId: string, manifest: JudgeImageManifest[]) {
  return manifest.flatMap((item, image) => Array.from({ length: item.chunks }, (_, chunk) =>
    imageRef(db, jobId, evidenceId, image, chunk)));
}

export async function loadJudgeImages(
  db: Firestore, jobId: string, imageCount: number, evidenceId?: string, manifest?: JudgeImageManifest[],
): Promise<StoredImage[]> {
  if (!imageCount) return [];
  if (evidenceId && manifest) {
    const refs = imageRefs(db, jobId, evidenceId, manifest);
    const docs = await Promise.all(refs.map(ref => ref.get()));
    return joinChunks(docs.flatMap(doc => doc.exists ? [doc.data() as ImageRow] : []), imageCount, manifest);
  }
  const snap = await db.collection(COLLECTIONS.judgeImages).where('jobId', '==', jobId).limit(MAX_JUDGE_IMAGE_CHUNKS + 1).get();
  if (snap.size > MAX_JUDGE_IMAGE_CHUNKS) throw new JudgeEvidenceError('Legacy judge image evidence exceeds its budget.');
  return joinChunks(snap.docs.map(doc => doc.data() as ImageRow), imageCount);
}

/** Called only inside an accepted terminal transition, before the job write. */
export async function stageJudgeImageCleanup(
  tx: Transaction, db: Firestore, jobId: string, evidenceId?: string, manifest?: JudgeImageManifest[], contextStored?: boolean,
): Promise<void> {
  if (evidenceId && manifest) {
    if (contextStored) tx.delete(contextRef(db, jobId, evidenceId));
    for (const ref of imageRefs(db, jobId, evidenceId, manifest)) tx.delete(ref);
    return;
  }
  // Legacy IDs were only scoped by jobId. Read and delete in this same
  // transaction so cleanup cannot race past another owner's transition.
  const legacy = await tx.get(db.collection(COLLECTIONS.judgeImages)
    .where('jobId', '==', jobId).limit(MAX_JUDGE_IMAGE_CHUNKS));
  for (const row of legacy.docs) tx.delete(row.ref);
}
