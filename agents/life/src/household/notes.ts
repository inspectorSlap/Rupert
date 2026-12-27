import { settings } from '../profile/settings';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import type { HouseholdNote } from './brief-block';

export async function activeHouseholdNotes(): Promise<HouseholdNote[]> {
  const snap = await db.collection(COL.householdNotes).where('removedAt', '==', null).get();
  return snap.docs.map(d => ({ id: d.id, text: String(d.get('text')), addedAt: String(d.get('addedAt')) }))
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

export async function householdNote(input: { action: 'add' | 'remove' | 'list'; text?: string; id?: string; reason?: string }): Promise<Record<string, unknown>> {
  if (input.action === 'list') return { notes: await activeHouseholdNotes() };
  if (input.action === 'add') {
    const text = input.text?.trim();
    if (!text) return { error: `A note needs its text, in ${settings.operatorName}\'s words.` };
    const ref = db.collection(COL.householdNotes).doc();
    await ref.set({ text, reason: input.reason ?? null, addedAt: new Date().toISOString(), removedAt: null });
    return { added: { id: ref.id, text } };
  }
  if (!input.id) return { error: 'Removing a note needs its id (list them first).' };
  const ref = db.collection(COL.householdNotes).doc(input.id);
  const snap = await ref.get();
  if (!snap.exists || snap.get('removedAt')) return { error: `No active note ${input.id}.` };
  await ref.update({ removedAt: new Date().toISOString(), removedReason: input.reason ?? null });
  return { removed: { id: input.id, text: snap.get('text') } };
}
