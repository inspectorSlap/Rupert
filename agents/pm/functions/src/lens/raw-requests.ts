export const LENS_RAW_REQUESTS = 'lensRawRequests';

export const RAW_REQUEST_SURFACES = new Set<string>([
  'pm.classifier-v1',
  'pm.draft-voice-v1',
  'pm.spam-filter-v1',
  'pm.gchat-chat-v1',
  'pm.dashboard-chat-v1',
]);

const MAX_SYSTEM = 8000;
const MAX_USER   = 24000;

export interface RawRequestRecord {
  surfaceId: string;
  correlationId: string;
  system: string;
  user: string;
  occurredAt: string;
}

function docId(correlationId: string): string {
  return correlationId.replace(/\//g, '_').slice(0, 400);
}

export async function storeRawRequest(rec: RawRequestRecord): Promise<void> {
  if (!RAW_REQUEST_SURFACES.has(rec.surfaceId)) return;
  const { db, admin } = await import('../firestore/admin');
  await db.collection(LENS_RAW_REQUESTS).doc(docId(rec.correlationId)).set({
    surfaceId:     rec.surfaceId,
    correlationId: rec.correlationId,
    system:        (rec.system ?? '').slice(0, MAX_SYSTEM),
    user:          (rec.user ?? '').slice(0, MAX_USER),
    occurredAt:    rec.occurredAt,
    storedAt:      admin.firestore.Timestamp.now(),
  });
}
