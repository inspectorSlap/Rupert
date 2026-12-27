import { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, ensureSignedIn, functions, onAuthStateChanged } from '../firebase';

/**
 * The badges (`badges`, written only by the awardBadge callable from the server's catalog).
 * The kiosk renders them and asks for one when a chapter is finished; it never writes them.
 */
export interface Badge {
  id: string;
  title: string;
  level: number;
  chapter: string;
  blurb: string;
}

export function useBadges(): Badge[] {
  const [badges, setBadges] = useState<Badge[]>([]);
  useEffect(() => {
    let unsub: (() => void) | undefined;
    ensureSignedIn().catch(() => {});
    const off = onAuthStateChanged(auth, (user) => {
      if (!user || unsub) return;
      unsub = onSnapshot(
        collection(db, 'badges'),
        (snap) => setBadges(snap.docs.map((d) => d.data() as Badge)),
        () => setBadges([]),
      );
    });
    return () => {
      off();
      unsub?.();
    };
  }, []);
  return badges;
}

/** Ask for a badge. `awarded` is true only the first time — that's when to celebrate. */
export async function awardBadge(badgeId: string): Promise<{ awarded: boolean; badge: Badge } | null> {
  try {
    await ensureSignedIn();
    const r = await httpsCallable<{ badgeId: string }, { awarded: boolean; badge: Badge }>(functions, 'awardBadge')({ badgeId });
    return r.data;
  } catch {
    return null; // offline: the lab reports progress again next time it loads
  }
}
