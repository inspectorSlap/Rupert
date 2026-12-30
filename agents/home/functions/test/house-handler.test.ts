import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TopicEnvelope } from '../src/contracts/home-data-v1';
import { handleHouse, type HouseRequest } from '../src/house/handler';

const topics = (JSON.parse(readFileSync(join(__dirname, 'fixtures/home-data/bundle-ok.json'), 'utf8')) as { topics: TopicEnvelope[] }).topics;
const deps = (over = {}) => ({ authorize: vi.fn(async () => 'home-1' as string | null), publications: vi.fn(async () => topics), groceries: vi.fn(async () => '{"version":1}'), orders: vi.fn(async () => null), change: vi.fn(async (cs: { id: string }[]) => cs.map((c) => ({ id: c.id, state: 'done' as const }))), noteContact: vi.fn(async () => undefined), cart: vi.fn(async () => null), recipes: vi.fn(async () => ['r0123456789abcdef']), ...over });
const get: HouseRequest = { method: 'GET', path: '/home-data', authorization: 'Bearer x' };

describe('the house endpoint', () => {
  it('answers one fetch with every topic', async () => {
    const d = deps();
    const r = await handleHouse(get, d);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ version: 1, topics });
    expect(r.headers['Cache-Control']).toBe('private, no-store');
    expect(d.authorize).toHaveBeenCalledWith('Bearer x', 'home-data');
    expect(d.noteContact).toHaveBeenCalledWith('home-1');
  });

  it('answers an unchanged poll with 304 and no body, and still counts it as contact', async () => {
    const etag = (await handleHouse(get, deps())).headers.ETag!;
    const d = deps();
    expect(await handleHouse({ ...get, ifNoneMatch: `"other", W/${etag}` }, d)).toMatchObject({ status: 304, body: '', headers: { ETag: etag } });
    expect(d.noteContact).toHaveBeenCalled();
    const changed = await handleHouse({ ...get, ifNoneMatch: etag }, deps({ publications: async () => topics.slice(1) }));
    expect(changed.status).toBe(200);
  });

  it('reads nothing for a caller it does not know', async () => {
    const d = deps({ authorize: async () => null });
    expect((await handleHouse(get, d)).status).toBe(401);
    expect(d.publications).not.toHaveBeenCalled();
    expect(d.noteContact).not.toHaveBeenCalled();
  });

  it('refuses other paths and methods before looking at a credential', async () => {
    const d = deps();
    expect((await handleHouse({ ...get, path: '/house-status' }, d)).status).toBe(404);
    expect(await handleHouse({ ...get, method: 'POST' }, d)).toMatchObject({ status: 405, headers: { Allow: 'GET' } });
    expect(d.authorize).not.toHaveBeenCalled();
  });

  it('still answers when the contact note fails', async () => {
    expect((await handleHouse(get, deps({ noteContact: async () => { throw new Error('down'); } }))).status).toBe(200);
  });

  it('takes a read of the cart only with the cart credential, keeps only what it uses, and answers with the call', async () => {
    const call = { item_updates: [{ product_id: '3', quantity: 1 }], quick_add_search_queries: [] };
    const d = deps({ cart: vi.fn(async () => call) });
    const send = (body: unknown): HouseRequest => ({ method: 'POST', path: '/cart', authorization: 'Bearer x', body: typeof body === 'string' ? body : JSON.stringify(body) });
    const r = await handleHouse(send({ version: 1, run: 'r1', items: [{ product_id: '3', name: 'Tea', size: '20 ct', quantity: 2, quantity_type: 'each', price: '$4' }] }), d);
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { version: 1, call }]);
    expect(d.authorize).toHaveBeenCalledWith('Bearer x', 'cart');
    expect(d.cart).toHaveBeenCalledWith({ run: 'r1', items: [{ item: '3', name: 'Tea', size: '20 ct', quantity: 2, unit: 'each' }] });
    await handleHouse(send({ version: 1, run: 'r1', failed: 'The cart tool did not answer.' }), d);
    expect(d.cart).toHaveBeenLastCalledWith({ run: 'r1', failed: 'The cart tool did not answer.' });
    const no = deps();
    for (const [body, status] of [['{', 400], [{ version: 1, run: 'r 1', items: [] }, 400], [{ version: 1, items: [] }, 400], ['x'.repeat(262_145), 413]] as const) expect((await handleHouse(send(body), no)).status).toBe(status);
    expect((await handleHouse({ ...send({}), method: 'GET' }, no)).status).toBe(405);
    expect((await handleHouse(send({ version: 1, run: 'r', items: [] }), { ...no, authorize: async () => null })).status).toBe(401);
    expect(no.cart).not.toHaveBeenCalled();
  });

  it('takes the recipes only with their own credential, and answers with what it lacks', async () => {
    const letter = { version: 1, kept: [{ id: 'r0123456789abcdef', rev: 1 }], recipes: [] }, d = deps();
    const send = (body: unknown): HouseRequest => ({ method: 'POST', path: '/recipes', authorization: 'Bearer x', body: typeof body === 'string' ? body : JSON.stringify(body) });
    const r = await handleHouse(send(letter), d);
    expect([r.status, JSON.parse(r.body)]).toEqual([200, { version: 1, want: ['r0123456789abcdef'] }]);
    expect(d.authorize).toHaveBeenCalledWith('Bearer x', 'recipes');
    const no = deps();
    for (const [body, status] of [['{', 400], [{ ...letter, kept: [{ id: '../x', rev: 1 }] }, 400], [{ ...letter, recipes: [{ id: 'r0123456789abcdef' }] }, 400], ['x'.repeat(1_000_001), 413]] as const) expect((await handleHouse(send(body), no)).status).toBe(status);
    expect((await handleHouse({ ...send(letter), method: 'GET' }, no)).status).toBe(405);
    expect((await handleHouse(send(letter), { ...no, authorize: async () => null })).status).toBe(401);
    expect(no.recipes).not.toHaveBeenCalled();
  });
});
