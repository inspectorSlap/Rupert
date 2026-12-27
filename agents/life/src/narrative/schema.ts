import { firestore } from 'firebase-admin';

import { COL } from '../firestore/collections';

export type NarrativeId = `${string}_personal` | `${string}_professional`;
export type NarrativeStatus = 'draft' | 'approved';

export interface RecurringDeliverable {

  label: string;

  description: string;
}

export interface ClientDomain {

  domain: string;

  relationship_notes: string;
}

export interface NarrativeDoc {
  id:           NarrativeId;
  display_name: string;

  status:  NarrativeStatus;
  version: number;

  professional_context: string;

  agency_capabilities: string;

  client_domains: ClientDomain[];

  recurring_deliverables: RecurringDeliverable[];

  commitment_style: string;

  recent_focus: string;

  source_corpus_size: number;
  extracted_at:       string;
  last_modified_at:   string;
  skills_bucket_path?: string;
  last_published_at?:  string;
}

export async function getNarrativeDoc(
  db: firestore.Firestore,
  narrativeId: NarrativeId,
): Promise<NarrativeDoc | null> {
  const snap = await db.collection(COL.narrative).doc(narrativeId).get();
  return snap.exists ? (snap.data() as NarrativeDoc) : null;
}

export async function saveNarrativeDoc(
  db: firestore.Firestore,
  doc: NarrativeDoc,
): Promise<void> {
  await db.collection(COL.narrative).doc(doc.id).set(doc);
}
