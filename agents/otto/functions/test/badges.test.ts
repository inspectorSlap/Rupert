import { beforeEach, describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { FakeFirestore } from './helpers/fake-firestore';
import { awardBadgeCore } from '../src/services/badges';

const NOW = new Date('2026-11-14T21:00:00Z');
const LATER = new Date('2026-11-15T09:00:00Z');

describe('awardBadgeCore', () => {
  let fake: FakeFirestore;
  let db: Firestore;
  beforeEach(() => {
    fake = new FakeFirestore();
    db = fake as unknown as Firestore;
  });

  it('awards a catalog badge once, with its catalog details', async () => {
    const r = await awardBadgeCore(db, { badgeId: 'electrician-1' }, NOW);
    expect(r.awarded).toBe(true);
    expect(r.badge).toMatchObject({ id: 'electrician-1', title: 'Electrician', level: 1, chapter: 'circuit' });
    const snap = await db.collection('badges').doc('electrician-1').get();
    expect(snap.exists).toBe(true);
  });

  it('is idempotent: asking again keeps the first award', async () => {
    await awardBadgeCore(db, { badgeId: 'electrician-1' }, NOW);
    const again = await awardBadgeCore(db, { badgeId: 'electrician-1' }, LATER);
    expect(again.awarded).toBe(false);
    expect(new Date(again.badge.awardedAt).toISOString()).toBe(NOW.toISOString());
  });

  it('rejects an id that is not in the catalog, and any extra key', async () => {
    await expect(awardBadgeCore(db, { badgeId: 'wizard-99' }, NOW)).rejects.toThrow();
    await expect(awardBadgeCore(db, { badgeId: 'electrician-1', title: 'Hacker' }, NOW)).rejects.toThrow();
  });
});
