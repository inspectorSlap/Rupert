import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  const f = makeFakeFirestore();
  fake.db = f.db;
  return { db: f.db, admin: f.admin };
});
const pushes: { title: string; body: string; route?: string }[] = [];
vi.mock('../src/comms/push', () => ({ sendOperatorPush: vi.fn(async (title: string, body: string, route?: string) => { pushes.push({ title, body, route }); return true; }) }));
vi.mock('../src/firestore/db', () => ({ logNotification: vi.fn(async () => undefined) }));

import { deliver, DELIVERY_SOURCES } from '../src/comms/deliver';
import { CODE } from '../src/comms/made-by';
import { COL } from '../src/firestore/collections';

const feedDocs = () => [...(fake.db._store.get(COL.feed)?.values() ?? [])];

beforeEach(() => { fake.db._store.clear(); pushes.length = 0; });

describe('a push-only source', () => {
  it('place questions are push-only and always push', () => {
    expect(DELIVERY_SOURCES['place-questions']).toMatchObject({ defaultPush: 'always', pushOnly: true });
  });
  it('pushes once, to Home, and writes no feed card', async () => {
    const r = await deliver({ madeBy: CODE, source: 'place-questions', title: 'Where were you?', body: "Were you at Tice's Corner Marketplace?", route: 'home', grounding: { requestId: 'q1' } });
    expect(r).toMatchObject({ feedId: '', pushed: true });
    expect(pushes).toEqual([{ title: 'Rupert — Where were you?', body: "Were you at Tice's Corner Marketplace?", route: 'home' }]);
    expect(feedDocs()).toHaveLength(0);
  });
  it('with no route, the tap still opens Home', async () => {
    await deliver({ madeBy: CODE, source: 'place-questions', title: 'Where were you?', body: 'Were you at the gym?' });
    expect(pushes[0].route).toBe('home');
  });
  it('a suppressed push writes nothing at all', async () => {
    const r = await deliver({ madeBy: CODE, source: 'place-questions', title: 't', body: 'b', suppressPush: true });
    expect(r.pushed).toBe(false);
    expect(pushes).toHaveLength(0);
    expect(feedDocs()).toHaveLength(0);
  });
});
