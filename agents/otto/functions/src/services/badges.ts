import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COLLECTIONS } from '../lib/types';

/**
 * The child's badges — earned by finishing things on the kiosk (a puzzle chapter, or catching enough of
 * Otto's lies). The catalog
 * lives here, server-side: the kiosk can only ask for a badge by id, and an id not in the catalog is
 * rejected. Awarding is idempotent — a badge is earned once; asking again returns it unchanged.
 */
export const BADGES = {
  'electrician-1': {
    title: 'Electrician',
    level: 1,
    chapter: 'circuit',
    blurb: 'Finished Chapter 1 · Circuit Lab — every lesson and every puzzle.',
  },
  'lie-detector-1': {
    title: 'Lie Detector',
    level: 1,
    chapter: 'lies',
    blurb: 'Caught 25 of Otto’s lies in Two Truths and a Lie.',
  },
} as const;

export type BadgeId = keyof typeof BADGES;
export const BADGE_IDS = Object.keys(BADGES) as [BadgeId, ...BadgeId[]];

export const AwardBadgeInputSchema = z.object({ badgeId: z.enum(BADGE_IDS) }).strict();
export type AwardBadgeInput = z.infer<typeof AwardBadgeInputSchema>;

export interface BadgeDoc {
  id: BadgeId;
  title: string;
  level: number;
  chapter: string;
  blurb: string;
  awardedAt: Date;
}

export async function awardBadgeCore(
  db: Firestore,
  input: unknown,
  now: Date,
): Promise<{ awarded: boolean; badge: BadgeDoc }> {
  const { badgeId } = AwardBadgeInputSchema.parse(input);
  const ref = db.collection(COLLECTIONS.badges).doc(badgeId);
  const snap = await ref.get();
  if (snap.exists) return { awarded: false, badge: snap.data() as BadgeDoc };
  const badge: BadgeDoc = { id: badgeId, ...BADGES[badgeId], awardedAt: now };
  await ref.set(badge);
  return { awarded: true, badge };
}
