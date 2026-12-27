import { createHash } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { ServiceError } from '../lib/errors';
import { COLLECTIONS, type AddNoteInput } from '../lib/types';

const noteInput = z.strictObject({
  body: z.string().trim().min(1).max(500),
  operationId: z.uuid().transform(id => id.toLowerCase()),
});

const noteRequest = z.strictObject({ note: noteInput });

export function parseAddNoteRequest(input: unknown): AddNoteInput {
  const result = noteRequest.safeParse(input);
  if (!result.success) {
    throw new ServiceError('invalid-argument', 'Provide an operation ID and a note between 1 and 500 characters.');
  }
  return result.data.note;
}

/** Notes are immutable. The saved body doubles as the original operation's payload. */
export async function addNoteCore(db: Firestore, deviceUid: string, input: unknown): Promise<{ id: string }> {
  const { body, operationId } = parseAddNoteRequest(input);
  const key = createHash('sha256').update(JSON.stringify([deviceUid, operationId])).digest('hex');
  const ref = db.collection(COLLECTIONS.notes).doc(`note-${key}`);
  await db.runTransaction(async tx => {
    const prior = await tx.get(ref);
    if (!prior.exists) {
      tx.create(ref, { body, author: 'kid', createdAt: FieldValue.serverTimestamp() });
    } else if (prior.get('body') !== body) {
      throw new ServiceError('already-exists', 'That note operation ID was already used.');
    }
  });
  return { id: ref.id };
}
