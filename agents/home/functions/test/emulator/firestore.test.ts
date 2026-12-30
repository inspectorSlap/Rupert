// What only a real Firestore can prove. Run by `npm run test:emulator`.
import { beforeEach, describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TopicContent } from '../../src/contracts/home-data-v1';
import { COL } from '../../src/firestore/collections';
import { authorizeHouse, credentialId, mintHouseCredential } from '../../src/house/credentials';
import { lastContactMs, noteContact } from '../../src/house/contact';
import { emitStatus } from '../../src/exchange/status';
import { claimJudgeJob, enqueueJudgeJob, settleJudgeJob, sweepJudgeJobs, JUDGE_MAX_ATTEMPTS, JUDGE_TIMEOUT_S } from '../../src/judges/queue';
import type { JudgeJobInput } from '../../src/judges/job';
import { getDb } from '../../src/platform/runtime';
import { publish, readPublications } from '../../src/publications/store';
import { readOrders, recordOrders, type Order } from '../../src/shopping/history';
import { addToList, leaveList, readList, settleList } from '../../src/shopping/list';
import { FindingsSchema } from '../../src/groceries/findings';
import { ChangeSchema, type HouseGroceries } from '../../src/contracts/house-groceries-v1';
import { applyChanges } from '../../src/groceries/changes';
import { readCart, rowId, takeRead } from '../../src/groceries/cart';
import { startCart } from '../../src/groceries/cart-start';
import { itemId, keptFeed, keptOrders, productId, refreshFeed } from '../../src/groceries/feed';
import { askLook, MAX_A_DAY, recentLooks, runLook } from '../../src/groceries/looks';
import { checkPrices, ONE_RUN_MS } from '../../src/prices/run';
import { saveShelf } from '../../src/prices/shelf';
import { saveStoreProduct } from '../../src/prices/store';
import { nameKey } from '../../src/shopping/item';
import { planShopOnce } from '../../src/groceries/run';
import { askNightly, readShopDay } from '../../src/groceries/day';
import { moveShop } from '../../src/groceries/move';
import { readShop } from '../../src/groceries/shop';
import { readRecipes, takeRecipes } from '../../src/recipes/book';
import { claimPlan, currentPlan, latestPlan, saveFindings, settlePlan } from '../../src/groceries/store';

const db = getDb();
const PROJECT = process.env.GCLOUD_PROJECT!;
beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
});
const down = (fetchedAt: string): TopicContent => ({ topic: 'weather', fetchedAt, ttlSeconds: 3600, status: 'unavailable', reason: 'source-error', data: null });

describe('publications', () => {
  it('gives racing publishers one forward-only sequence', async () => {
    const at = '2026-12-10T12:00:00Z';
    const out = await Promise.all(Array.from({ length: 5 }, () => publish(db, down(at))));
    expect(out.map((e) => e!.revision).sort()).toEqual([1, 2, 3, 4, 5]);
    expect((await readPublications(db)).map((e) => e.revision)).toEqual([5]);
  });

  it('never replaces newer data with older, or anything with content that breaks the contract', async () => {
    await publish(db, down('2026-12-10T12:00:00Z'));
    expect(await publish(db, down('2026-12-10T11:00:00Z'))).toBeNull();
    await expect(publish(db, { ...down('2026-12-10T13:00:00Z'), ttlSeconds: 1 })).rejects.toThrow();
    expect(await readPublications(db)).toMatchObject([{ revision: 1, fetchedAt: '2026-12-10T12:00:00Z' }]);
  });

  it('leaves out a stored topic that breaks the contract and keeps the others', async () => {
    await publish(db, { topic: 'calendar', fetchedAt: '2026-12-10T12:00:00Z', ttlSeconds: 900, status: 'empty', data: null });
    await db.collection(COL.publications).doc('weather').set({ revision: 1, envelope: { topic: 'weather' } });
    expect((await readPublications(db)).map((e) => e.topic)).toEqual(['calendar']);
  });
});

describe('house credentials', () => {
  const token = 'a'.repeat(43);
  const now = Date.parse('2026-12-10T12:00:00Z');
  const store = (data: object, t = token) => db.collection(COL.houseCredentials).doc(credentialId(t)).set(data);
  const ask = (t = token) => authorizeHouse(db, `Bearer ${t}`, 'home-data', now);

  it('accepts the old and the new one during a change-over, and neither after its end', async () => {
    const next = 'b'.repeat(43);
    await store({ home: 'home-1', channel: 'home-data', notAfter: '2026-12-11T00:00:00Z' });
    await store({ home: 'home-1', channel: 'home-data', notAfter: null }, next);
    expect([await ask(), await ask(next)]).toEqual(['home-1', 'home-1']);
    await store({ home: 'home-1', channel: 'home-data', notAfter: '2026-12-10T12:00:00Z' });
    expect([await ask(), await ask(next)]).toEqual([null, 'home-1']);
  });

  it('mints one that works, beside the one in use, and stores only its hash', async () => {
    await store({ home: 'home-1', channel: 'home-data', notAfter: null });
    let minted = '';
    const { id } = await mintHouseCredential(db, 'home-1', 'home-data', (t) => { minted = t; });
    expect([await ask(), await ask(minted)]).toEqual(['home-1', 'home-1']);
    const saved = await db.collection(COL.houseCredentials).doc(id).get();
    expect(saved.data()).toEqual({ home: 'home-1', channel: 'home-data', notAfter: null });
  });

  it('mints nothing for a channel we do not serve, or when the token could not be saved', async () => {
    const save = () => { throw new Error('disk full'); };
    await expect(mintHouseCredential(db, 'home-1', 'home-actions', () => undefined)).rejects.toThrow();
    await expect(mintHouseCredential(db, 'home-1', 'home-data', save)).rejects.toThrow('disk full');
    expect((await db.collection(COL.houseCredentials).get()).size).toBe(0);
  });

  it('refuses an unknown token, a short one, another channel and a malformed record', async () => {
    expect(await ask()).toBeNull();
    expect(await ask('short')).toBeNull();
    await store({ home: 'home-1', channel: 'home-actions', notAfter: null });
    expect(await ask()).toBeNull();
    await store({ home: 'home-1', channel: 'home-data' });
    expect(await ask()).toBeNull();
  });
});

describe('status', () => {
  it('sends what it measured under a new sequence number each time', async () => {
    const now = Date.now();
    expect(await lastContactMs(db)).toBeNull();
    await noteContact(db, 'home-1', now);
    const sent: any[] = [];
    const post = async (_t: string, key: string, payload: any) => { sent.push({ key, payload }); return { commandId: 'c', status: 'accepted' }; };
    const run = () => emitStatus({ db, probe: async () => ({ ok: true, detail: 'v' }), post, now: () => now });
    await run(); await run();
    expect(sent.map((s) => s.key)).toEqual(['home-status-1', 'home-status-2']);
    expect(sent[0].payload.components.map((c: any) => c.status)).toEqual(['yellow', 'green', 'green']);
  });
});

describe('the judge queue', () => {
  const input: JudgeJobInput = { judgeSurfaceId: 'home.sample.quality-v1', dimensionIds: ['d'], rubric: 'r', rubricFile: 'f#RUBRIC', subjectEventId: 'e1', subjectSurfaceId: 'home.sample-v1', correlationId: 'c', runMode: 'production', surfaceSystem: 's', surfaceInput: 'i', output: 'o', groundingFacts: '' };
  const id = 'e1__home.sample.quality-v1';
  const status = async () => (await db.collection(COL.judge_jobs).doc(id).get()).data()!;

  it('queues once, is claimed once, and drops the prompt when done', async () => {
    await enqueueJudgeJob(input, async () => 'v1');
    await enqueueJudgeJob(input, async () => 'v2');
    const claims = (await Promise.all([claimJudgeJob(id), claimJudgeJob(id)])).filter(Boolean);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ verdictEventId: 'v1', attempts: 1, output: 'o' });
    expect(await settleJudgeJob(id, 'someone-else', { ok: true, score: 1 })).toBe(false);
    expect(await settleJudgeJob(id, claims[0]!.attemptId, { ok: true, score: 8 })).toBe(true);
    const done = await status();
    expect(done).toMatchObject({ status: 'done', score: 8 });
    for (const k of ['rubric', 'surfaceSystem', 'surfaceInput', 'output']) expect(done[k]).toBeUndefined();
  });

  it('takes back a job whose worker died, and the dead attempt can no longer settle it', async () => {
    await enqueueJudgeJob(input, async () => 'v1');
    const first = await claimJudgeJob(id);
    expect(await sweepJudgeJobs()).toEqual({ requeued: 0, gaveUp: 0 });
    expect(await sweepJudgeJobs(Date.now() + JUDGE_TIMEOUT_S * 1000 + 1)).toEqual({ requeued: 1, gaveUp: 0 });
    const second = await claimJudgeJob(id);
    expect(second).toMatchObject({ attempts: 2, verdictEventId: 'v1' });
    expect(await settleJudgeJob(id, first!.attemptId, { ok: true, score: 1 })).toBe(false);
    expect((await status()).status).toBe('running');
  });

  it('retries a job that stands behind more than a page of jobs out of attempts', async () => {
    const jobs = db.collection(COL.judge_jobs), batch = db.batch();
    for (let i = 0; i < 150; i++) batch.set(jobs.doc(`a-${String(i).padStart(3, '0')}`), { status: 'failed', attempts: JUDGE_MAX_ATTEMPTS, error: 'lens down' });
    batch.set(jobs.doc('z-waiting'), { status: 'failed', attempts: 1, error: 'lens down' });
    await batch.commit();
    expect(await sweepJudgeJobs()).toEqual({ requeued: 1, gaveUp: 150 });
    expect((await jobs.doc('z-waiting').get()).get('status')).toBe('queued');
    expect((await jobs.doc('a-000').get()).data()).toEqual({ status: 'gave-up', attempts: JUDGE_MAX_ATTEMPTS, error: 'lens down' });
    expect(await sweepJudgeJobs()).toEqual({ requeued: 0, gaveUp: 0 });
  });
});

describe('shopping', () => {
  const T = Date.parse('2026-12-10T12:00:00Z');
  const utcDay = (iso: string) => iso.slice(0, 10);
  const order = (ref: string, over: Partial<Order> = {}): Order => ({
    source: 'instacart', ref, store: 'Sample Market', day: '2026-12-11', deliveredAt: null,
    items: [{ name: 'Whole Milk', productId: '42', quantity: 1, unit: 'each', paidCents: 349, regularCents: null }], ...over,
  });
  const names = async () => (await readList(db)).map((l) => `${l.quantity} ${l.name}`);

  it('records an order once, and never writes over one that disagrees', async () => {
    const many = Array.from({ length: 205 }, (_, i) => order(`o${i}`));
    expect((await recordOrders(db, many)).added).toHaveLength(205);
    const again = await recordOrders(db, [order('o0'), order('o1', { store: 'Elsewhere' }), order('new')]);
    expect(again).toMatchObject({ unchanged: 1, conflicts: [{ ref: 'o1' }], added: [{ ref: 'new' }] });
    const stored = await readOrders(db);
    expect(stored).toHaveLength(206);
    expect(stored.every((o) => o.store === 'Sample Market')).toBe(true);
  });

  it('keeps one line when two people add the same thing at once, at the larger quantity', async () => {
    const added = await Promise.all([addToList(db, { name: 'Whole milk' }, T), addToList(db, { name: ' whole  MILK ', quantity: 2 }, T)]);
    expect(added.filter((a) => !a.already)).toHaveLength(1);
    await addToList(db, { name: 'whole milk' }, T + 1);
    expect((await readList(db)).map((l) => l.quantity)).toEqual([2]);
  });

  it('marks a line that leaves, deletes nothing, and lets it come back', async () => {
    await addToList(db, { name: 'Eggs', quantity: 3 }, T);
    expect([await leaveList(db, 'eggs', 'removed', T), await leaveList(db, 'eggs', 'removed', T), await leaveList(db, 'bread', 'bought', T)]).toEqual([true, false, false]);
    expect(await names()).toEqual([]);
    expect((await db.collection(COL.shoppingList).get()).size).toBe(1);
    expect((await addToList(db, { name: 'Eggs' }, T)).already).toBe(false);
    expect(await names()).toEqual(['1 Eggs']);
  });

  it('settles only the lines an order answers', async () => {
    await addToList(db, { name: 'Milk, whole', productId: '42' }, T);
    await addToList(db, { name: 'Eggs' }, T);
    expect(await settleList(db, [order('old', { day: '2026-12-09' })], utcDay, T)).toEqual([]);
    expect(await settleList(db, [order('now')], utcDay, T)).toEqual(['Milk, whole']);
    expect(await names()).toEqual(['1 Eggs']);
  });
});

describe('grocery plans', () => {
  const T = Date.parse('2026-12-08T12:00:00Z');
  const tally = { planned: 1, bought: 1 };
  const findings = (day: string) => FindingsSchema.parse({
    day, first_order: '2026-09-01', last_order: '2026-12-01', trips: 5, recent_orders: [], second_trips: { count: 0, items: 0, repeated: 0 },
    record: { weeks: 1, levels: { probably: tally, maybe: tally }, bought_again: 1, caught: 1 },
    products: [{ ref: 'p1', name: 'Milk', key: 'milk', status: 'probably', score: 0.8, weeks_bought: 5, weeks: 5, last_bought: '2026-12-01', days_since: 7, usual_gap_days: 7, quantity: 1, unit: 'each', usual_cents: null, best_cents: null, times_on_sale: 0, keeps: false }],
  });
  const planned = { plan: { headline: 'Milk.', items: [], notes: [], leftOut: [] }, model: 'm', correlationId: 'c', eventId: null };
  const stored = async (day: string) => (await db.collection(COL.groceryFindings).doc(day).get()).data();

  it('plans saved findings once, sees the list, and plans again when the list changes', async () => {
    await saveFindings(db, findings('2026-12-08'), T);
    const seen: string[][] = [];
    const plan = async (_: unknown, home: { list: { name: string }[] }) => { seen.push(home.list.map((l) => l.name)); return planned; };
    expect(await planShopOnce(db, await stored('2026-12-08'), T, plan)).toMatchObject({ status: 'done' });
    expect(await planShopOnce(db, await stored('2026-12-08'), T, plan)).toEqual({ status: 'skipped' });
    await addToList(db, { name: 'Tea' }, T);
    expect(await planShopOnce(db, await stored('2026-12-08'), T, plan)).toMatchObject({ status: 'done' });
    expect(seen.map((l) => l.includes('Tea'))).toEqual([false, true]);
    expect(await latestPlan(db)).toMatchObject({ day: '2026-12-08', status: 'done', plan: { headline: 'Milk.' } });
    // A shop that is over is not planned.
    await addToList(db, { name: 'Salt' }, T);
    expect(await planShopOnce(db, await stored('2026-12-08'), T + 30 * 24 * 3_600_000, plan)).toEqual({ status: 'skipped' });
  });

  it('keeps why one failed, and lets it be asked for again', async () => {
    await saveFindings(db, findings('2026-12-09'), T);
    const data = await stored('2026-12-09');
    expect(await planShopOnce(db, data, T, async () => { throw new Error('no routing'); })).toEqual({ status: 'failed', error: 'no routing' });
    expect(await latestPlan(db)).toMatchObject({ day: '2026-12-09', status: 'failed', error: 'no routing' });
    expect(await planShopOnce(db, data, T, async () => planned)).toMatchObject({ status: 'done' });
  });

  it('gives a plan to one runner, frees it when that one dies, and drops an overtaken answer', async () => {
    const claims = await Promise.all([claimPlan(db, '2026-12-10', 'a', T), claimPlan(db, '2026-12-10', 'a', T)]);
    expect(claims.sort()).toEqual([false, true]);
    expect(await claimPlan(db, '2026-12-10', 'a', T + 6 * 60_000)).toBe(true);
    expect(await claimPlan(db, '2026-12-10', 'b', T)).toBe(true);
    expect(await settlePlan(db, '2026-12-10', 'a', planned)).toBe(false);
    expect(await settlePlan(db, '2026-12-10', 'b', planned)).toBe(true);
  });
});

describe('security rules', () => {
  it('let no client read or write, signed in or not', async () => {
    const env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync(join(__dirname, '../../../firestore.rules'), 'utf8') } });
    for (const ctx of [env.unauthenticatedContext(), env.authenticatedContext('anyone')]) {
      for (const col of Object.values(COL)) {
        await assertFails(ctx.firestore().collection(col).doc('x').get());
        await assertFails(ctx.firestore().collection(col).doc('x').set({ a: 1 }));
      }
    }
    await env.cleanup();
  });
});

describe('the tablet\'s groceries', () => {
  const DAY = '2026-12-19', NOW = Date.parse('2026-12-13T15:00:00Z');
  const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
  const say = (n: number, c: object) => ChangeSchema.parse({ id: uuid(n), at: '2026-12-13T15:00:00Z', ...c });
  const item = (name: string, over: object = {}) => ({
    key: name.toLowerCase(), sku: null, name, from: 'script', likely: 'probably', why: null, kind: null, evidence: [], quantity: 2, unit: 'each', usualCents: null, bestCents: null, shortLife: null, checkFirst: false, buyAhead: null, ...over,
  });
  const bought = (name: string) => ({ name, productId: null, quantity: 1, unit: 'each', paidCents: 100, regularCents: null });
  const plan = (...items: object[]) => db.collection(COL.groceryPlans).doc(DAY).set({ day: DAY, hash: 'h', status: 'done', startedAt: Timestamp.fromMillis(NOW), plan: { headline: 'Go.', items, notes: [], leftOut: [] } });
  const state = async () => JSON.parse(await keptFeed(db, NOW)) as HouseGroceries;
  beforeEach(async () => {
    await recordOrders(db, [{ source: 'other', ref: '1', store: 'S', day: '2026-12-09', deliveredAt: null, items: [bought('Acme Jam Plum'), bought('Acme Jam Fig'), bought('Salt')] }]);
    await plan(item('Acme Jam Plum'), item('Salt', { likely: 'maybe' }));
  });

  it('raises the revision only when something changed, and never leaves an old feed on top', async () => {
    expect((await state()).revision).toBe(1);
    await refreshFeed(db, NOW + 60_000);
    expect(await state()).toMatchObject({ revision: 1, at: '2026-12-13T15:00:00Z' });
    await Promise.all([1, 2, 3].map(async (n) => { await addToList(db, { name: `Thing ${n}` }, NOW + n); await refreshFeed(db, NOW); }));
    expect((await state()).list.map((l) => l.name)).toEqual(['Thing 1', 'Thing 2', 'Thing 3']);
  });

  it('acts on a change once, and answers it the same when it is sent again', async () => {
    const want = say(1, { do: 'want', product: null, name: 'Candles', quantity: 2 });
    expect(await applyChanges(db, [want], NOW)).toEqual([{ id: uuid(1), state: 'done' }]);
    await leaveList(db, 'Candles', 'removed', NOW);
    expect(await applyChanges(db, [want], NOW)).toEqual([{ id: uuid(1), state: 'done' }]);
    expect(await readList(db)).toEqual([]);
  });

  it('keeps ticks, amounts and swaps when the plan is made again', async () => {
    const jam = itemId(DAY, 'acme jam plum'), salt = itemId(DAY, 'salt');
    expect(await applyChanges(db, [
      say(1, { do: 'set', item: salt, in: true, quantity: 3 }), say(2, { do: 'swap', item: jam, product: productId('acme jam fig') }),
      say(3, { do: 'swap', item: jam, product: productId('salt') }), say(4, { do: 'set', item: 'igone', in: true, quantity: 1 }),
    ], NOW)).toEqual([{ id: uuid(1), state: 'done' }, { id: uuid(2), state: 'done' }, { id: uuid(3), state: 'refused', reason: 'invalid' }, { id: uuid(4), state: 'refused', reason: 'gone' }]);
    await plan(item('Salt', { likely: 'maybe', quantity: 9 }), item('Acme Jam Plum'));
    await refreshFeed(db, NOW);
    expect((await state()).plan!.items.map((i) => [i.id, i.name, i.in, i.quantity])).toEqual([[jam, 'Acme Jam Fig', true, 2], [salt, 'Salt', true, 3]]);
  });

  it('moves the shop when a person says so, and takes what they changed with it', async () => {
    const at = (day: string) => [itemId(day, 'acme jam plum'), itemId(day, 'salt')] as const;
    await applyChanges(db, [say(1, { do: 'set', item: at(DAY)[1], in: true, quantity: 3 })], NOW);
    for (const no of ['2026-12-12', '2026-12-28', 'Friday']) expect(await moveShop(db, no, NOW)).toBe(false);
    expect(await readShopDay(db)).toBeNull();
    expect(await moveShop(db, '2026-12-17', NOW)).toBe(true);
    expect(await readShopDay(db)).toEqual({ day: '2026-12-17', by: 'person', after: null });
    const moved = (await state()).plan!;
    expect([moved.day, moved.state, moved.items.map((i) => [i.id, i.in, i.quantity])]).toEqual(['2026-12-17', 'making', [[at('2026-12-17')[0], true, 2], [at('2026-12-17')[1], true, 3]]]);
    // A tick made on the old day's screen finds its item, after a second move too.
    expect(await applyChanges(db, [say(2, { do: 'set', item: at(DAY)[0], in: false, quantity: 2 })], NOW)).toEqual([{ id: uuid(2), state: 'done' }]);
    expect((await state()).plan!.items[0]).toMatchObject({ id: at('2026-12-17')[0], in: false });
    expect(await moveShop(db, '2026-12-18', NOW)).toBe(true);
    expect(await applyChanges(db, [say(3, { do: 'set', item: at(DAY)[0], in: true, quantity: 4 })], NOW)).toEqual([{ id: uuid(3), state: 'done' }]);
    expect((await state()).plan!.items[0]).toMatchObject({ id: at('2026-12-18')[0], in: true, quantity: 4 });
    expect(await moveShop(db, '2026-12-17', NOW)).toBe(true);
    // The findings for the new day take it over; the night after keeps the day.
    expect(await claimPlan(db, '2026-12-17', 'h2', NOW)).toBe(true);
    expect((await askNightly(db, NOW + 24 * 3_600_000)).day).toBe('2026-12-17');
    expect((await currentPlan(db))!.day).toBe('2026-12-17');
  });

  it('remembers a suggested day a person said no to, and that the day stands', async () => {
    const suggestedDay = { day: '2026-12-17', why: 'Candles.' };
    await plan(item('Salt'));
    await db.collection(COL.groceryPlans).doc(DAY).update({ 'plan.suggestedDay': suggestedDay, 'plan.list': [{ name: 'Candles', neededBy: '2026-12-17', waitForSale: false, whenWhy: 'A party.' }] });
    expect(await moveShop(db, DAY, NOW)).toBe(true);
    expect(await readShop(db, DAY)).toMatchObject({ declined: { day: '2026-12-17', needs: ['Candles'] } });
    expect(await readShopDay(db)).toMatchObject({ day: DAY, by: 'person' });
  });

  it('moves or keeps the day from the tablet, and refuses one the shop cannot be on', async () => {
    const suggestedDay = { day: '2026-12-17', why: 'Candles.' };
    await db.collection(COL.groceryPlans).doc(DAY).update({ 'plan.suggestedDay': suggestedDay });
    await refreshFeed(db, NOW);
    expect((await state()).plan!.suggest).toEqual(suggestedDay);
    expect(await applyChanges(db, [say(1, { do: 'day', day: DAY })], NOW)).toEqual([{ id: uuid(1), state: 'done' }]);
    expect((await state()).plan).toMatchObject({ day: DAY, state: 'ready', suggest: null });
    expect(await applyChanges(db, [say(2, { do: 'day', day: '2026-12-12' }), say(3, { do: 'day', day: '2026-12-17' }), say(4, { do: 'set', item: itemId(DAY, 'salt'), in: true, quantity: 2 })], NOW))
      .toEqual([{ id: uuid(2), state: 'refused', reason: 'invalid' }, { id: uuid(3), state: 'done' }, { id: uuid(4), state: 'done' }]);
    expect((await state()).plan).toMatchObject({ day: '2026-12-17', state: 'making', suggest: null });
    expect((await state()).plan!.items.find((i) => i.name === 'Salt')).toMatchObject({ in: true, quantity: 2 });
  });

  it('keeps the past orders beside the feed, at a revision that rises only with a new order', async () => {
    const first = await state();
    expect([first.orders, JSON.parse((await keptOrders(db))!)]).toMatchObject([1, { version: 1, revision: 1, orders: [{ day: '2026-12-09', items: [{}, {}, {}] }] }]);
    await addToList(db, { name: 'Candles' }, NOW);
    await refreshFeed(db, NOW);
    expect(await state()).toMatchObject({ revision: first.revision + 1, orders: 1 });
    await recordOrders(db, [{ source: 'other', ref: '2', store: 'S', day: '2026-12-12', deliveredAt: null, items: [bought('Salt')] }]);
    await refreshFeed(db, NOW);
    expect((await state()).orders).toBe(2);
    expect((JSON.parse((await keptOrders(db))!) as { revision: number; orders: { day: string }[] })).toMatchObject({ revision: 2, orders: [{ day: '2026-12-12' }, { day: '2026-12-09' }] });
  });

  it('settles on the day already planned for when it runs for the first time', async () => {
    expect(await askNightly(db, NOW)).toEqual({ day: DAY, by: 'code', after: null });
  });

  it('puts what is ticked on the list, and changes and takes off a line', async () => {
    await applyChanges(db, [say(1, { do: 'to_list', day: DAY })], NOW);
    const now = await state();
    expect([now.plan!.listed, now.list.map((l) => [l.name, l.quantity])]).toEqual([true, [['Acme Jam Plum', 2]]]);
    const line = now.list[0]!.id;
    expect(await applyChanges(db, [say(2, { do: 'line', line, quantity: 5 }), say(3, { do: 'to_list', day: '2026-12-26' })], NOW)).toEqual([{ id: uuid(2), state: 'done' }, { id: uuid(3), state: 'refused', reason: 'gone' }]);
    expect((await state()).list[0]!.quantity).toBe(5);
    await applyChanges(db, [say(4, { do: 'line', line, quantity: 0 })], NOW);
    expect((await state()).list).toEqual([]);
    expect(await applyChanges(db, [say(5, { do: 'line', line, quantity: 1 })], NOW)).toEqual([{ id: uuid(5), state: 'refused', reason: 'gone' }]);
  });

  it('refuses a line past what the tablet can hold', async () => {
    await Promise.all(Array.from({ length: 120 }, (_, n) => addToList(db, { name: `Thing ${n}` }, NOW)));
    expect(await applyChanges(db, [say(1, { do: 'want', product: null, name: 'One more', quantity: 1 }), say(2, { do: 'want', product: null, name: 'thing 5', quantity: 4 }), say(3, { do: 'to_list', day: DAY })], NOW))
      .toEqual([{ id: uuid(1), state: 'refused', reason: 'limit' }, { id: uuid(2), state: 'done' }, { id: uuid(3), state: 'refused', reason: 'limit' }]);
  });

  it('runs a search, shows what it found, and says so when the store refuses', async () => {
    const listed = (sku: string, name: string) => ({ product: { sku, name, size: null, picture: null, pound: null, each: { regularCents: 300, nowCents: 300, saleEnds: null } }, department: 'Grocery', aisle: 'Crackers', shelf: '', tags: [], rating: null, reviews: 0, alcohol: false });
    await saveShelf(db, { sku: '9', askedAt: new Date(NOW).toISOString(), listed: listed('9', 'Ritz Crackers') });
    await applyChanges(db, [say(1, { do: 'look', text: 'ritz crackers' })], NOW);
    expect((await state()).looks).toEqual([{ id: uuid(1), text: 'ritz crackers', state: 'looking', products: [] }]);
    const asked: string[] = [];
    const store = { departments: async () => [{ key: '1', addresses: ['https://greengrocer.test/shop/product/8-Ritz-Crackers-Mini', 'https://greengrocer.test/shop/product/7-Soap'] }], listing: async (sku: string) => { asked.push(sku); return listed(sku, 'Ritz Crackers Mini'); } };
    expect(await runLook(db, uuid(1), 'ritz crackers', store, () => NOW, async () => {})).toEqual({ found: 2, failed: false });
    await refreshFeed(db, NOW);
    const done = await state();
    expect(asked).toEqual(['8']);
    expect(done.looks[0]!.products.map((id) => done.products.find((p) => p.id === id)!.name)).toEqual(['Ritz Crackers', 'Ritz Crackers Mini']);
    await applyChanges(db, [say(2, { do: 'look', text: 'soap' })], NOW + 1);
    await runLook(db, uuid(2), 'soap', { ...store, departments: async () => { throw new Error('no'); } }, () => NOW, async () => {});
    await refreshFeed(db, NOW);
    expect((await state()).looks.map((l) => l.state)).toEqual(['failed', 'done']);
  });

  it('finds a brand the store leaves out of its list, and never shows another brand for it', async () => {
    const names: Record<string, string> = { 1: 'Acme Crackers', 2: 'Ritz Crackers', 3: 'Ritz Crackers Original', 4: 'Soap' };
    const listed = (sku: string) => ({ product: { sku, name: names[sku]!, size: null, picture: null, pound: null, each: { regularCents: 300, nowCents: 300, saleEnds: null } }, department: 'Grocery', aisle: 'Crackers', shelf: '', tags: [], rating: null, reviews: 0, alcohol: false });
    const asked: string[] = [];
    const store = {
      departments: async () => [{ key: '1', addresses: ['1-Crackers', '2-Crackers', '3-Crackers-Original', '4-Soap'].map((a) => `https://greengrocer.test/shop/product/${a}`) }],
      listing: async (sku: string) => { asked.push(sku); return listed(sku); },
    };
    await askLook(db, uuid(1), 'Ritz crackers', NOW);
    expect(await runLook(db, uuid(1), 'Ritz crackers', store, () => NOW, async () => {})).toEqual({ found: 2, failed: false });
    expect(asked.sort()).toEqual(['1', '2', '3']);
    expect((await recentLooks(db, 1, NOW))[0]!.found.map((r) => r.listed!.product.name)).toEqual(['Ritz Crackers', 'Ritz Crackers Original']);
  });

  it('stops a button that is stuck asking the store', async () => {
    for (let n = 1; n <= MAX_A_DAY; n += 1) expect(await askLook(db, uuid(n), 'soap', NOW)).toBe(true);
    expect(await askLook(db, uuid(99), 'soap', NOW)).toBe(false);
    expect(await askLook(db, uuid(1), 'soap', NOW)).toBe(true);
    expect(await askLook(db, uuid(99), 'soap', NOW + 25 * 3_600_000)).toBe(true);
  });
});

describe('the morning prices', () => {
  it('asks the store once when the scheduler sends the run twice', async () => {
    const at = Date.parse('2026-12-14T10:00:00Z');
    await recordOrders(db, [{ source: 'other', ref: '1', store: 'S', day: '2026-12-12', deliveredAt: null, items: [{ name: 'Oat Milk', productId: null, quantity: 1, unit: 'each', paidCents: 400, regularCents: null }] }]);
    let lists = 0;
    const store = { product: async () => null, listing: async () => null, departments: async () => { lists += 1; return []; } };
    const run = (ms: number) => checkPrices(db, () => ms, store, async () => {});
    const both = await Promise.all([run(at), run(at + 11_000)]);
    expect(both.filter((r) => r === null)).toHaveLength(1);
    const once = lists;
    expect(once).toBeGreaterThan(0);
    expect(await run(at + ONE_RUN_MS - 1)).toBeNull();
    expect(lists).toBe(once);
    expect(await run(at + 24 * 3_600_000)).not.toBeNull();
  });
});

describe('the Instacart cart', () => {
  const T = Date.parse('2026-12-20T15:00:00Z');
  const set = (n: number, over: object) => ChangeSchema.parse({ id: `00000000-0000-4000-8000-00000000c00${n}`, at: '2026-12-20T14:59:00Z', do: 'cart_set', row: null, product: null, name: 'Gold Kiwis', quantity: 2, unit: 'each', ...over });
  const row = (item: string, name: string, quantity: number) => ({ item, name, size: null, quantity, unit: 'each' as const });

  it('keeps a change from a tablet, makes it in one call, and shows it done once the cart holds it', async () => {
    expect(await takeRead(db, { run: 'a', items: [row('1', 'Salt', 3)] }, T)).toBeNull();
    const results = await applyChanges(db, [set(1, {}), set(2, { row: rowId('1'), name: 'Salt', quantity: 1 }), set(3, { row: rowId('9'), name: 'Tea' })], T);
    expect(results.map((r) => ('reason' in r ? r.reason : r.state))).toEqual(['done', 'done', 'gone']);
    const call = await takeRead(db, { run: 'b', items: [row('1', 'Salt', 3)] }, T + 1000);
    expect(call).toEqual({ item_updates: [{ product_id: '1', quantity: 1 }], quick_add_search_queries: [{ query: 'Gold Kiwis', quantity: 2 }] });
    // Another run reading meanwhile neither settles that call nor makes a second one.
    expect(await takeRead(db, { run: 'c', items: [row('1', 'Salt', 3)] }, T + 2000)).toBeNull();
    expect((await readCart(db)).changes.map((c) => c.state)).toEqual(['sending', 'sending']);
    expect(await takeRead(db, { run: 'b', items: [row('1', 'Salt', 1), row('7', 'Greengrocer Gold Kiwis', 2)] }, T + 3000)).toBeNull();
    const { cart, changes } = await readCart(db);
    expect([changes.map((c) => c.state), cart!.added]).toEqual([['done', 'done'], { 'gold kiwis': { item: '7', quantity: 2 } }]);
    const feed = JSON.parse(await refreshFeed(db, T + 4000)) as HouseGroceries;
    expect(feed.cart!.rows.map((r) => [r.name, r.quantity])).toEqual([['Salt', 1], ['Greengrocer Gold Kiwis', 2]]);
    expect(feed.cart!.pending.map((p) => p.state)).toEqual(['done', 'done']);
    // Taken off again: only what the task added goes.
    await applyChanges(db, [set(4, { quantity: 0 })], T + 5000);
    expect(await takeRead(db, { run: 'd', items: [row('1', 'Salt', 1), row('7', 'Greengrocer Gold Kiwis', 3)] }, T + 6000)).toEqual({ item_updates: [{ product_id: '7', quantity: 1 }], quick_add_search_queries: [] });
  });

  it('turns the pounds on the plan into a count, by the store\'s two prices for it', async () => {
    const key = nameKey('Sample Plums'), price = (cents: number) => ({ regularCents: cents, nowCents: cents, saleEnds: null });
    await recordOrders(db, [{ source: 'instacart', ref: 'plums', store: 'Sample Market', day: '2026-12-11', deliveredAt: null, items: [{ name: 'Sample Plums', productId: null, quantity: 2, unit: 'lb', paidCents: 138, regularCents: null }] }]);
    await saveStoreProduct(db, { key, sku: '1', soughtAt: null, checkedAt: '2026-12-20T10:00:00.000Z', product: { sku: '1', name: 'Sample Plums', size: '1 lb.', picture: null, each: price(27), pound: price(69) } });
    await applyChanges(db, [set(1, { product: productId(key), name: 'Sample Plums', quantity: 2.1, unit: 'lb' })], T);
    expect((await readCart(db)).changes.map((c) => [c.quantity, c.unit, c.pieces])).toEqual([[2.1, 'lb', 5]]);
    expect((await takeRead(db, { run: 'a', items: [] }, T + 1000))!.quick_add_search_queries).toEqual([{ query: 'Sample Plums', quantity: 5 }]);
  });

  it('remembers the cart before it emptied as the newest order, and a newer word replaces one not yet made', async () => {
    await takeRead(db, { run: 'a', items: [row('1', 'Salt', 3)] }, T);
    await applyChanges(db, [set(1, {}), set(2, { quantity: 5 })], T);
    expect((await readCart(db)).changes.map((c) => [c.quantity, c.state])).toEqual([[2, 'replaced'], [5, 'waiting']]);
    await takeRead(db, { run: 'a', items: [] }, T + 1000);
    await refreshFeed(db, T + 2000);
    const orders = JSON.parse((await keptOrders(db))!);
    expect(orders.orders[0]).toMatchObject({ day: '2026-12-20', fromCart: true, items: [{ name: 'Salt', quantity: 3 }] });
    expect(await takeRead(db, { run: 'a', failed: 'no answer' }, T + 3000)).toBeNull();
    expect((await readCart(db)).cart!.state).toBe('failed');
  });

  it('starts the task for a change no run will take with it, and only then', async () => {
    const calls: { url: string; init: RequestInit }[] = [], warned: string[] = [];
    let status = 200;
    const deps = { task: { id: 'trig_made1up', key: 'a-made-up-key' }, warn: (why: string) => { warned.push(why); }, fetchFn: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}', { status }); }) as unknown as typeof fetch };
    expect(await startCart(db, T, deps)).toBe('not needed');
    await applyChanges(db, [set(1, {}), set(2, { name: 'Tea', quantity: 1 })], T);
    expect(await startCart(db, T, { ...deps, task: null })).toBe('not needed');
    expect(await startCart(db, T, deps)).toBe('started');
    expect([calls[0]!.url, new Headers(calls[0]!.init.headers).get('authorization'), calls[0]!.init.body]).toEqual(['https://api.anthropic.com/v1/claude_code/routines/trig_made1up/fire', 'Bearer a-made-up-key', '{}']);
    // Another change before that run has read goes with it. So does one made while the run is making its call.
    await applyChanges(db, [set(3, { name: 'Oats', quantity: 1 })], T + 1000);
    expect(await startCart(db, T + 1000, deps)).toBe('not needed');
    expect((await takeRead(db, { run: 'a', items: [] }, T + 9000))!.quick_add_search_queries).toHaveLength(3);
    await applyChanges(db, [set(4, { name: 'Salt', quantity: 1 })], T + 10_000);
    expect(await startCart(db, T + 10_000, deps)).toBe('not needed');
    const held = [row('1', 'Gold Kiwis', 2), row('2', 'Tea', 1), row('3', 'Oats', 1)];
    expect((await takeRead(db, { run: 'a', items: held }, T + 15_000))!.quick_add_search_queries).toEqual([{ query: 'Salt', quantity: 1 }]);
    expect(await takeRead(db, { run: 'a', items: [...held, row('4', 'Salt', 1)] }, T + 20_000)).toBeNull();
    // That run is over, so the next change starts one. A start that fails is said, and the next change tries again.
    await applyChanges(db, [set(5, { name: 'Rice', quantity: 1 })], T + 30_000);
    status = 429;
    expect([await startCart(db, T + 30_000, deps), warned]).toEqual(['failed', ['HTTP 429']]);
    status = 200;
    expect([await startCart(db, T + 31_000, deps), calls.length]).toEqual(['started', 3]);
    // One that never read holds nothing up for long, and a read that failed ends its run.
    expect(await startCart(db, T + 31_000 + 121_000, deps)).toBe('started');
    await takeRead(db, { run: 'b', failed: 'no address' }, T + 160_000);
    expect(await startCart(db, T + 161_000, deps)).toBe('started');
  });
});

describe('the household\'s recipes', () => {
  const id = (n: number) => `r${String(n).padStart(16, '0')}`;
  const whole = (n: number, rev = 1) => ({ id: id(n), rev, name: `Dish ${n} v${rev}`, serves: '', time: '', ingredients: ['1 egg'], steps: [], url: '', added: `2026-12-0${n}T12:00:00Z` });
  const letter = (kept: [number, number][], recipes: ReturnType<typeof whole>[] = []) => ({ version: 1 as const, kept: kept.map(([n, rev]) => ({ id: id(n), rev })), recipes });
  const names = async () => (await readRecipes(db)).recipes.map((r) => r.name);

  it('follow the house: asked for when new or changed, out of the answers when removed, back without being sent', async () => {
    expect(await readRecipes(db)).toEqual({ sentAt: null, recipes: [] });
    expect(await takeRecipes(db, letter([[1, 1], [2, 1]]), 0)).toEqual([id(1), id(2)]);
    expect(await takeRecipes(db, letter([[1, 1], [2, 1]], [whole(1), whole(2)]), 1000)).toEqual([]);
    expect([await names(), (await readRecipes(db)).sentAt]).toEqual([['Dish 2 v1', 'Dish 1 v1'], '1970-01-01T00:00:01.000Z']);
    expect(await takeRecipes(db, letter([[1, 2]]), 0)).toEqual([id(1)]);
    expect(await names()).toEqual(['Dish 1 v1']);
    expect(await takeRecipes(db, letter([[1, 2], [2, 1]], [whole(1, 2)]), 0)).toEqual([]);
    expect(await names()).toEqual(['Dish 2 v1', 'Dish 1 v2']);
    expect(await takeRecipes(db, letter([]), 0)).toEqual([]);
    expect([await names(), (await db.collection(COL.recipes).get()).size]).toEqual([[], 2]);
  });
});
