import { settings } from './settings';
import { db, admin } from '../firestore/admin';
import { COL, SUB } from '../firestore/collections';
import { flush } from '../platform/flush-context';

export interface OperatorProfile {

  priorities: string[];

  knownPatterns: string[];
  communication: {

    knownBeforeBrief: string[];

    skip: string[];
    style: string;
  };
  version: number;
}

export type ProfileChangeSource = 'seed' | 'reply' | 'learning' | 'operator' | 'revert';
export interface ProfileChange {
  op: 'add' | 'remove' | 'set';

  path: ProfilePath;
  value: string;
  source: ProfileChangeSource;
  reason: string;

  ref?: string;
}
export const PROFILE_PATHS = ['priorities', 'knownPatterns', 'communication.knownBeforeBrief', 'communication.skip', 'communication.style'] as const;
export type ProfilePath = typeof PROFILE_PATHS[number];

const ref = () => db.collection(COL.profile).doc('operator');

export const PROFILE_SEED: OperatorProfile = settings.operator;

function getPath(p: OperatorProfile, path: ProfilePath): string[] | string {
  return path.startsWith('communication.') ? (p.communication as any)[path.split('.')[1]] : (p as any)[path];
}

export async function getOperatorProfile(): Promise<OperatorProfile> {
  const snap = await ref().get();
  if (snap.exists) return snap.data() as OperatorProfile;
  if (!flush.active()) await seedOperatorProfile().catch(() => false);
  return PROFILE_SEED;
}

export async function seedOperatorProfile(): Promise<boolean> {
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref());
    if (snap.exists) return false;
    tx.set(ref(), { ...PROFILE_SEED, updatedAt: admin.firestore.Timestamp.now() });
    tx.set(ref().collection(SUB.changes).doc(), {
      op: 'set', path: 'profile', value: JSON.stringify(PROFILE_SEED), before: null, source: 'seed',
      reason: settings.seedReason, at: admin.firestore.Timestamp.now(), revertedAt: null,
    });
    return true;
  });
}

export async function applyProfileChange(c: ProfileChange): Promise<string | null> {
  if (!PROFILE_PATHS.includes(c.path)) throw new Error(`unknown profile path ${c.path}`);
  const value = String(c.value ?? '').trim();
  if (!value) throw new Error('empty profile value');
  if (flush.suppress('applyProfileChange', { ...c, value })) return 'flush-suppressed';
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref());
    const p: OperatorProfile = snap.exists ? (snap.data() as OperatorProfile) : structuredClone(PROFILE_SEED);
    const before = getPath(p, c.path);
    let after: string[] | string;
    if (c.path === 'communication.style') {
      if (c.op !== 'set') throw new Error('communication.style only supports set');
      after = value;
    } else {
      const list = Array.isArray(before) ? before : [];
      if (c.op === 'add') after = list.some(x => x.toLowerCase() === value.toLowerCase()) ? list : [...list, value];
      else if (c.op === 'remove') after = list.filter(x => x !== value);
      else throw new Error(`${c.path} supports add/remove`);
    }
    if (JSON.stringify(after) === JSON.stringify(before)) return null;
    const [head, leaf] = c.path.split('.');
    const next = leaf ? { ...p, communication: { ...p.communication, [leaf]: after } } : { ...p, [head]: after };
    tx.set(ref(), { ...next, version: (p.version ?? 1) + 1, updatedAt: admin.firestore.Timestamp.now() });
    const changeRef = ref().collection(SUB.changes).doc();
    tx.set(changeRef, {
      op: c.op, path: c.path, value, before: JSON.stringify(before), after: JSON.stringify(after),
      source: c.source, reason: c.reason, ref: c.ref ?? null, at: admin.firestore.Timestamp.now(), revertedAt: null,
    });
    return changeRef.id;
  });
}

export async function revertProfileChange(changeId: string): Promise<boolean> {
  return db.runTransaction(async tx => {
    const cRef = ref().collection(SUB.changes).doc(changeId);
    const [cSnap, pSnap] = await Promise.all([tx.get(cRef), tx.get(ref())]);
    if (!cSnap.exists || cSnap.get('revertedAt') || !pSnap.exists) return false;
    const path = cSnap.get('path') as ProfilePath;
    if (!PROFILE_PATHS.includes(path)) return false;
    const before = JSON.parse(cSnap.get('before'));
    const p = pSnap.data() as OperatorProfile;
    const [head, leaf] = path.split('.');
    const next = leaf ? { ...p, communication: { ...p.communication, [leaf]: before } } : { ...p, [head]: before };
    tx.set(ref(), { ...next, version: (p.version ?? 1) + 1, updatedAt: admin.firestore.Timestamp.now() });
    tx.update(cRef, { revertedAt: admin.firestore.Timestamp.now() });
    tx.set(ref().collection(SUB.changes).doc(), {
      op: 'set', path, value: cSnap.get('before'), before: JSON.stringify(getPath(p, path)), after: cSnap.get('before'),
      source: 'revert', reason: `revert of ${changeId}`, ref: changeId, at: admin.firestore.Timestamp.now(), revertedAt: null,
    });
    return true;
  });
}

export async function recentProfileChanges(limit = 20): Promise<Record<string, unknown>[]> {
  const s = await ref().collection(SUB.changes).orderBy('at', 'desc').limit(limit).get();
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}

export function formatProfile(p: OperatorProfile): string {
  const list = (xs: string[]) => xs.length ? xs.map(x => `- ${x}`).join('\n') : '- (none yet)';
  const { labels } = settings;
  return `${labels.title}
${labels.priorities}
${list(p.priorities)}
${labels.patterns}
${list(p.knownPatterns)}
${labels.alreadySeen} ${p.communication.knownBeforeBrief.join(', ')}
${labels.skip}
${list(p.communication.skip)}
${labels.style} ${p.communication.style}`;
}
