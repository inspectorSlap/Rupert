import { firestore } from 'firebase-admin';

import { COL } from '../firestore/collections';

export type VoiceId = `${string}_personal` | `${string}_professional`;

export type VoiceStatus = 'draft' | 'approved';

export type VoiceRegister = 'casual' | 'professional' | 'mixed';

export type VoiceListUsage = 'rarely' | 'sometimes' | 'often';

export type VoiceParagraphNorm = 'short' | 'medium' | 'long';

export type ModifiedBy = 'extractor' | 'human' | 'proposal';

export interface VoiceVocabulary {

  preferred_terms:  string[];

  avoided_terms:    string[];

  register:         VoiceRegister;
}

export interface VoiceStructure {

  typical_length_words: { min: number; max: number; median: number };

  opener_patterns:      string[];

  closer_patterns:      string[];
  formatting: {
    uses_bullets:    VoiceListUsage;
    uses_emphasis:   VoiceListUsage;
    paragraph_norm:  VoiceParagraphNorm;
  };
}

export interface VoiceLenses {
  delivering_bad_news:  string;
  asking_for_things:    string;
  declining:            string;
  acknowledging:        string;
  pushing_back:         string;
}

export interface VoiceMarkers {
  semicolon_rate:           number;

  em_dash_rate:             number;

  en_dash_rate:             number;
  rhetorical_question_rate: number;

  self_reference_rate:      number;
}

export interface VoiceSyntacticQuirk {

  name: string;

  description: string;

  pattern: string;

  reproduction_note: string;

  example: string;
}

export interface VoiceModificationHistoryEntry {
  timestamp:    string;
  modified_by:  ModifiedBy;
  proposal_id?: string;
  summary:      string;
}

export interface VoiceDoc {
  id:               VoiceId;
  display_name:     string;
  description:      string;

  status:           VoiceStatus;
  version:          number;

  tone:    string;

  posture: string;

  vocabulary: VoiceVocabulary;
  structure:  VoiceStructure;
  lenses:     VoiceLenses;

  markers:    VoiceMarkers;

  syntactic_quirks: VoiceSyntacticQuirk[];

  source_corpus_size:  number;
  extracted_at:        string;
  last_modified_at:    string;
  last_modified_by:    ModifiedBy;
  modification_history: VoiceModificationHistoryEntry[];

  skills_bucket_path?: string;
  last_published_at?:  string;
}

export async function getVoiceDoc(
  db: firestore.Firestore,
  voiceId: VoiceId,
): Promise<VoiceDoc | null> {
  const snap = await db.collection(COL.voices).doc(voiceId).get();
  return snap.exists ? (snap.data() as VoiceDoc) : null;
}

export async function saveVoiceDoc(
  db: firestore.Firestore,
  doc: VoiceDoc,
): Promise<void> {
  await db.collection(COL.voices).doc(doc.id).set(doc);
}

export async function listVoiceDocs(
  db: firestore.Firestore,
): Promise<VoiceDoc[]> {
  const snap = await db.collection(COL.voices).get();
  return snap.docs.map(d => d.data() as VoiceDoc);
}
