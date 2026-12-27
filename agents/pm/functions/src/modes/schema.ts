import { firestore } from 'firebase-admin';

export type ModeId =
  | 'answer_question'
  | 'schedule_meeting'
  | 'decline_politely'
  | 'deliver_bad_news'
  | 'acknowledge_receipt'
  | 'request_clarification'
  | 'provide_update'
  | 'confirm_decision';

export interface ModeDoc {
  id:             ModeId;
  displayName:    string;
  whenToUse:      string;
  toneModifier:   string;
  structureHints: {
    targetWordCount: number;
    paragraphGuidance: string;
    openerGuidance:  string;
  };
  version:        number;
  updatedAt:      string;
}

const MODES_COLLECTION = 'modes';

export async function getModeDoc(
  db: firestore.Firestore,
  modeId: ModeId,
): Promise<ModeDoc | null> {
  const snap = await db.collection(MODES_COLLECTION).doc(modeId).get();
  return snap.exists ? (snap.data() as ModeDoc) : null;
}

export async function listModeDocs(
  db: firestore.Firestore,
): Promise<ModeDoc[]> {
  const snap = await db.collection(MODES_COLLECTION).orderBy('id').get();
  return snap.docs.map(d => d.data() as ModeDoc);
}
