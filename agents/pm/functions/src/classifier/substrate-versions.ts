import { createHash } from 'crypto';
import { db } from '../firestore/admin';
import { zone } from '../profile/settings';
import { localDay } from '../platform/local-time';

export interface VersionSubstrate {
  'prompt_versions.classifier':      string;
  'prompt.injected_date':            string;
  'firestore_versions.brands':       string;
  'firestore_versions.clickupLists': string;
  'firestore_versions.senders':      string;
}

function sha1OfList(items: readonly string[]): string {
  return createHash('sha1').update(items.join('\n')).digest('hex');
}

export async function computeVersionSubstrate(
  system: string,
  user:   string,
): Promise<VersionSubstrate> {
  const [brandsSnap, listsSnap, sendersSnap] = await Promise.all([
    db.collection('brands').get(),
    db.collection('clickupLists').get(),
    db.collection('senders').get(),
  ]);
  const brands       = brandsSnap.docs.map(d => d.id).sort();
  const clickupLists = listsSnap.docs.map(d => d.id).sort();
  const senders      = sendersSnap.docs.map(d => d.id).sort();

  const promptHash   = createHash('sha1').update(system + user).digest('hex');
  const injectedDate = localDay(new Date(), zone);

  return {
    'prompt_versions.classifier':      promptHash,
    'prompt.injected_date':            injectedDate,
    'firestore_versions.brands':       sha1OfList(brands),
    'firestore_versions.clickupLists': sha1OfList(clickupLists),
    'firestore_versions.senders':      sha1OfList(senders),
  };
}
