import { firestore } from 'firebase-admin';

export type Formality = 'formal' | 'semi-formal' | 'casual';
export type ResponseExpectation = 'immediate' | 'same-day' | 'flexible';
export type PersonaConfidence = 'high' | 'medium' | 'low';

export interface PersonaDoc {
  id:                 string;
  recipientEmail:     string;
  recipientName:      string;
  brandId:            string;

  formality:          Formality;
  prefersStructure:   boolean;
  responseExpectation: ResponseExpectation;

  detectedPatterns:   string[];
  manualNotes:        string;

  extractedAt:        string;
  lastUpdatedAt:      string;
  sourceMessageCount: number;
  confidence:         PersonaConfidence;
}

const PERSONAS_COLLECTION = 'personas';

export function personaIdFromEmail(email: string): string {
  return email.toLowerCase().replace(/[@.]/g, '_').replace(/[^a-z0-9_]/g, '');
}

export async function getPersonaDoc(
  db: firestore.Firestore,
  recipientEmail: string,
): Promise<PersonaDoc | null> {
  const id = personaIdFromEmail(recipientEmail);
  const snap = await db.collection(PERSONAS_COLLECTION).doc(id).get();
  return snap.exists ? (snap.data() as PersonaDoc) : null;
}

export async function savePersonaDoc(
  db: firestore.Firestore,
  doc: PersonaDoc,
): Promise<void> {
  await db.collection(PERSONAS_COLLECTION).doc(doc.id).set(doc, { merge: true });
}
