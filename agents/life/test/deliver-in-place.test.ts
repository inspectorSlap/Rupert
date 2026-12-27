// deliver's `inPlace`: a card that already pushed takes new text and nothing else. Never a second push, never a new card.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  const f = makeFakeFirestore();
  fake.db = f.db;
  return { db: f.db, admin: f.admin };
});
const pushes: string[] = [];
vi.mock('../src/comms/push', () => ({ sendOperatorPush: vi.fn(async (title: string) => { pushes.push(title); return true; }) }));
vi.mock('../src/firestore/db', () => ({ logNotification: vi.fn(async () => undefined) }));

import { deliver, cardDocId } from '../src/comms/deliver';
import { CODE } from '../src/comms/made-by';
import { COL } from '../src/firestore/collections';

const card = (key: string) => fake.db._store.get(COL.feed)?.get(cardDocId(key));
const outcome = { madeBy: CODE, source: 'swarm-health' as const, cardKey: 'health:pm', severity: 'warning' as const };

beforeEach(() => { fake.db._store.clear(); pushes.length = 0; });

describe("deliver's inPlace", () => {
  it('rewrites the pushed card\'s text, with no second push, keeping its push record', async () => {
    expect((await deliver({ ...outcome, title: 'PM is down', body: 'No reason given yet' })).pushed).toBe(true);
    expect(pushes).toHaveLength(1);
    expect(card('health:pm')).toMatchObject({ pushed: true, body: 'No reason given yet' });

    const r = await deliver({ ...outcome, title: 'PM is down', body: 'The database refused it', inPlace: true });
    expect(r).toMatchObject({ pushed: false, reason: 'updated in place' });
    expect(pushes).toHaveLength(1);
    expect(card('health:pm')).toMatchObject({ pushed: true, body: 'The database refused it', source: 'swarm-health' });
  });
  it('never makes a card that is not there, and needs a card named', async () => {
    expect(await deliver({ ...outcome, title: 't', body: 'b', inPlace: true })).toMatchObject({ feedId: '', pushed: false, reason: 'in place: no such card' });
    expect(card('health:pm')).toBeUndefined();
    const { cardKey: _, ...noKey } = outcome;
    void _;
    expect((await deliver({ ...noKey, title: 't', body: 'b', inPlace: true })).reason).toBe('in place: no card named');
    expect(pushes).toHaveLength(0);
  });
});
