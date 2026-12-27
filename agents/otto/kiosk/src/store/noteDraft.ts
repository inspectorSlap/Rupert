import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { httpsCallable } from 'firebase/functions';
import { auth, ensureSignedIn, functions, onAuthStateChanged } from '../firebase';
import { NoteDraftRegistry, type NoteRequest, type NoteResult, type NoteSlot } from '../lib/noteDraft';
import { holdSoftReload } from '../lib/softReload';

const storage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  removeItem: (key: string) => window.localStorage.removeItem(key),
};
const uncertain: NoteResult = { status: 'unknown', message: 'Otto couldn’t confirm the save. Try again.' };

async function sendNote(owner: string, input: NoteRequest): Promise<NoteResult> {
  try {
    await ensureSignedIn();
    if (auth.currentUser?.uid !== owner) return uncertain;
    const { data } = await httpsCallable<{ note: NoteRequest }, { id: string }>(functions, 'addNote')({ note: input });
    return auth.currentUser?.uid === owner && typeof data?.id === 'string' && data.id.length ? { status: 'saved' } : uncertain;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'functions/invalid-argument' || code === 'functions/already-exists') return { status: 'rejected', message: 'Otto couldn’t use that note. Edit it and try again.' };
    return uncertain;
  }
}

export function useNoteOwner(): string | undefined {
  const [owner, setOwner] = useState(() => auth.currentUser?.uid);
  useLayoutEffect(() => onAuthStateChanged(auth, (user) => setOwner(user?.uid)), []);
  return owner;
}

const drafts = new NoteDraftRegistry(storage, holdSoftReload);
const noSubscription = () => () => {};
const emptySnapshot = () => 0;

export function useNoteDraft(owner: string | undefined, slot: NoteSlot) {
  const draft = owner ? drafts.get(owner, slot) : undefined;
  useSyncExternalStore(draft?.subscribe ?? noSubscription, draft?.snapshot ?? emptySnapshot, emptySnapshot);
  return {
    body: draft?.body ?? '',
    pending: !!draft?.request,
    busy: !!draft?.busy,
    locked: !draft || draft.locked,
    message: draft?.message ?? '',
    edit(body: string) { draft?.edit(body); },
    save: () => owner && draft ? draft.save((input) => sendNote(owner, input)) : Promise.resolve(false),
  };
}

export type NoteEditor = ReturnType<typeof useNoteDraft>;
