import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, ensureSignedIn, functions, onAuthStateChanged } from '../firebase';
import { parseRiddle, type RiddleView } from '../lib/riddle';
import { parseRiddleReceipt, type RiddleDelivery, type RiddleRequest } from '../lib/riddleAttempts';

export function useRiddleOwner(): string | null {
  const [owner, setOwner] = useState(() => auth.currentUser?.uid ?? null);
  useEffect(() => onAuthStateChanged(auth, (user) => setOwner(user?.uid ?? null)), []);
  return owner;
}

/**
 * The riddle (`riddles/current`, written only by the server: the daily postRiddle and the
 * riddleAction callable). The kiosk shows it and sends the guesses, hint asks and give-ups; the
 * server decides everything, and the answer only arrives once the riddle is closed.
 */
export function useRiddle(): RiddleView | null {
  const [riddle, setRiddle] = useState<RiddleView | null>(null);
  useEffect(() => {
    let unsub: (() => void) | undefined;
    let owner: string | null = null;
    ensureSignedIn().catch(() => {});
    const off = onAuthStateChanged(auth, (user) => {
      const uid = user?.uid ?? null;
      if (owner === uid) return;
      owner = uid;
      unsub?.();
      setRiddle(null);
      if (!uid) return;
      unsub = onSnapshot(
        doc(db, 'riddles', 'current'),
        (snap) => {
          if (owner !== uid) return;
          const next = parseRiddle(snap.data());
          setRiddle((prior) => prior && next?.id === prior.id && next.revision < prior.revision ? prior : next);
        },
        () => { if (owner === uid) setRiddle(null); },
      );
    });
    return () => {
      owner = null;
      off();
      unsub?.();
    };
  }, []);
  return riddle;
}

const UNKNOWN = 'Otto hasn’t confirmed that action. Check its status when you’re ready.';

export async function sendRiddle(req: RiddleRequest, owner: string): Promise<RiddleDelivery> {
  try {
    await ensureSignedIn();
    if (auth.currentUser?.uid !== owner) return { status: 'unknown', message: UNKNOWN };
    const { data } = await httpsCallable<RiddleRequest, unknown>(functions, 'riddleAction', { timeout: 60_000 })(req);
    return parseRiddleReceipt(data) ?? { status: 'unknown', message: UNKNOWN };
  } catch (err) {
    const code = (err as { code?: string })?.code ?? '';
    if (code === 'functions/resource-exhausted') return { status: 'rejected', message: 'That’s a lot of guesses — try a hint!' };
    if (code === 'functions/failed-precondition') return { status: 'rejected', message: 'The riddle changed before Otto could use that action.' };
    if (code === 'functions/invalid-argument' || code === 'functions/already-exists') return { status: 'rejected', message: 'Otto couldn’t use that action. Your answer is still here.' };
    return { status: 'unknown', message: UNKNOWN };
  }
}
