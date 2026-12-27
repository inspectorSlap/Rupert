import { db, admin } from '../firestore/admin';

export type QualityFailureType =
  | 'clickup-fp'
  | 'clickup-fn'
  | 'draft-heavy-edit';

export interface QualityFailure {
  id?:               string;
  type:              QualityFailureType;
  severity:          'low' | 'medium' | 'high';

  threadId?:         string;
  messageId?:        string;
  taskId?:           string;
  subject?:          string;
  brandId?:          string;

  evidence:          string;

  classificationId?: string;
  hilPairId?:        string;

  status:            'open' | 'dismissed' | 'promoted';
  promotedFixtureId?: string;

  detectedAt:        admin.firestore.Timestamp;
}

const COLLECTION = 'qualityFailures';

export async function writeQualityFailure(
  failure: Omit<QualityFailure, 'id' | 'status' | 'detectedAt'>
): Promise<string> {
  const ref = await db.collection(COLLECTION).add({
    ...failure,
    status:     'open',
    detectedAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}
