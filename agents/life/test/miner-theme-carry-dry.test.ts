import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  const f = makeFakeFirestore();
  fake.db = f.db;
  return { db: f.db, admin: f.admin };
});

import { findRecentThemeFinding, saveInvestigation } from '../src/miner/record';
import { flush } from '../src/platform/flush-context';

const inv = (finding: string) => ({ turns: [], finding: { finding, evidence: 'e', open_questions: 'q' } });

describe('theme carry-forward in a dry run', () => {
  beforeEach(async () => {
    await fake.db.collection('morningBrief').doc('2026-11-12').set({ date: '2026-11-12', v3: { investigations: { data: { 'theme:body': inv('saved in production') } } } });
  });

  it("a dry morning's finding reaches the next dry morning, and nothing is written", async () => {
    const run = await flush.run('t', async () => {
      await saveInvestigation('2026-11-13', 'theme:body', inv('found on the 13th'));
      return findRecentThemeFinding('2026-11-14', 'body');
    });
    expect(run.result).toMatchObject({ date: '2026-11-13', finding: 'found on the 13th' });
    expect((await fake.db.collection('morningBrief').doc('2026-11-13').get()).exists).toBe(false);
  });

  it('a morning the dry run did not cover is read from production', async () => {
    const run = await flush.run('t', () => findRecentThemeFinding('2026-11-14', 'body'));
    expect(run.result).toMatchObject({ date: '2026-11-12', finding: 'saved in production' });
  });

  it('outside a dry run, only production counts', async () => {
    await expect(findRecentThemeFinding('2026-11-14', 'body')).resolves.toMatchObject({ date: '2026-11-12' });
    await expect(findRecentThemeFinding('2026-11-20', 'body')).resolves.toBeNull(); // 8 days on: past the window
  });
});
