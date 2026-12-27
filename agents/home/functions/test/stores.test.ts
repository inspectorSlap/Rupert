// Which store Home reads, and what the tablets are told of it. The store is made up.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPicture, stateSchemaFor } from '../src/contracts/house-groceries-v1';
import type { StoreKind } from '../src/prices/kind';
import { chosenStore, installedStore, STORE } from '../src/prices/stores';
import { GREENGROCER, picture } from './helpers/greengrocer';

const NOW = Date.parse('2026-12-13T15:00:00Z');

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.doUnmock('../src/prices/stores'); vi.doUnmock('../src/platform/jobs'); vi.doUnmock('../src/platform/runtime'); vi.doUnmock('../src/groceries/feed'); vi.resetModules(); });

describe('choosing a store', () => {
  it('is off until one is named', () => {
    const never = () => { throw new Error('looked'); };
    expect([STORE, chosenStore(undefined, never), chosenStore(' ', never), chosenStore('none', never)]).toEqual([null, null, null, null]);
    expect(chosenStore('greengrocer', () => GREENGROCER)).toBe(GREENGROCER);
  });

  it('stops the start when the one named is not there', () => {
    expect(() => chosenStore('greengrocer', () => null)).toThrow('the store installed is none');
    expect(() => chosenStore('greengrocr', () => GREENGROCER)).toThrow('the store installed is "greengrocer"');
  });

  it("is the household's own code, given Home's modules and nothing outside them", () => {
    const dir = mkdtempSync(join(tmpdir(), 'home-store-')), write = (code: string, at = mkdtempSync(join(dir, 'x-'))) => { writeFileSync(join(at, 'index.js'), code); return at; };
    try {
      expect(installedStore(join(dir, 'none'))).toBeNull();
      expect(installedStore(write("exports.store = (host) => ({ id: 'mine', load: typeof host.load });"))).toEqual({ id: 'mine', load: 'function' });
      expect(() => installedStore(write('exports.shop = 1;'))).toThrow('must export store(host)');
      expect(() => installedStore(write("exports.store = (host) => host.load('../secrets');"))).toThrow('Not a Home module');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

/** The morning job with the scheduler, the database and the feed taken away. */
async function morning(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const asked = vi.fn(), refreshed = vi.fn(async () => '');
  vi.stubGlobal('fetch', asked);
  vi.doMock('../src/platform/jobs', () => ({ scheduledJob: (_n: string, _o: object, run: () => Promise<void>) => run }));
  vi.doMock('../src/platform/runtime', () => ({ getDb: () => ({}), REGION: 'us-central1' }));
  vi.doMock('../src/groceries/feed', () => ({ refreshFeed: refreshed }));
  const { storePrices } = await import('../src/entry/prices');
  return { run: storePrices as unknown as () => Promise<void>, asked, refreshed };
}

describe('the morning price job', () => {
  it.each(['', 'none'])('asks no store and does not fail with HOME_STORE "%s", and still ages the prices it has', async (store) => {
    const { run, asked, refreshed } = await morning({ HOME_STORE: store });
    await run();
    expect(asked).not.toHaveBeenCalled();
    expect(refreshed).toHaveBeenCalledTimes(1);
  });
});

/** The feed as a household with this store builds it, holding a photo from each store and an emptied cart. */
async function told(store: StoreKind | null) {
  vi.resetModules();
  vi.doMock('../src/prices/stores', () => ({ STORE: store }));
  const { project } = await import('../src/groceries/feed');
  const { OrderSchema } = await import('../src/shopping/history');
  const names = ['Tea', 'Oats'], photos = ['https://elsewhere.test/shelf/11.jpg', picture('12')];
  const feed = project({
    orders: [OrderSchema.parse({ source: 'other', ref: '1', store: 'S', day: '2026-12-09', deliveredAt: null, items: names.map((name) => ({ name, productId: null, quantity: 1, unit: 'each', paidCents: 400, regularCents: null })) })],
    store: new Map(names.map((name, i) => [name.toLowerCase(), { key: name.toLowerCase(), sku: `1${i}`, soughtAt: null, checkedAt: '2026-12-13T10:00:00Z', product: { sku: `1${i}`, name, size: null, picture: photos[i]!, pound: null, each: { regularCents: 400, nowCents: 400, saleEnds: null } } }])),
    shelf: [], findings: null, plan: null, shop: null, list: [], looks: [], nowMs: NOW,
    cart: { cart: { emptied: { at: '2026-12-12T10:00:00Z', day: '2026-12-12', rows: [{ item: '1', name: 'Tea', size: null, quantity: 1, unit: 'each' }] } } as never, changes: [] },
  });
  const state = { ...feed.state, cart: undefined, revision: 1, at: '2026-12-13T15:00:00Z', orders: 1 };
  return { state: JSON.parse(JSON.stringify(state)), label: feed.past[0]!.store, pictures: feed.state.products.map((p) => p.picture).filter(Boolean) };
}
/** What the house's own validator says, with `pictures` set as in the gateway's groceries.json. */
const house = (state: unknown, pictures: { host: string; path: string } | null): string => execFileSync('python3', ['-c', `
import sys, json
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import validate as v
where = json.loads(sys.argv[2])
try:
    v.state(sys.stdin.buffer.read(), *([v.Pictures(**where)] if where else [])); print('ok')
except v.Invalid as e:
    print(e.code)
`, join(__dirname, 'fixtures/house-groceries'), JSON.stringify(pictures)], { input: JSON.stringify(state), encoding: 'utf8' }).trim();

describe('what the tablets are told of the store', () => {
  it("is the store's name and its own photos", async () => {
    const r = await told(GREENGROCER);
    expect([r.label, r.pictures]).toEqual(['Greengrocer', ['https://pictures.greengrocer.test/shelf/12.jpg']]);
    expect(stateSchemaFor(GREENGROCER.pictures).safeParse(r.state).success).toBe(true);
    expect([house(r.state, GREENGROCER.pictures), house(r.state, null)]).toEqual(['ok', 'picture']);
  });

  it('is no photos and the cart service with no store, which any tablet takes', async () => {
    const r = await told(null);
    expect([r.label, r.pictures]).toEqual(['Instacart', []]);
    expect(house(r.state, null)).toBe('ok');
  });

  it('takes a photo only from the exact place', () => {
    const named = { ...GREENGROCER.pictures, file: '\\d{1,20}_Front' }, ok = 'https://pictures.greengrocer.test/shelf/11_Front';
    expect(isPicture(named, ok)).toBe(true);
    for (const bad of [`${ok}?wid=1`, ok.replace('https', 'http'), ok.replace('pictures.', 'pictures-'), ok.replace('/11_', '/x_'), `${ok}\n`, ok.replace('.test', '.test.elsewhere.test')]) expect(isPicture(named, bad)).toBe(false);
    expect(isPicture(GREENGROCER.pictures, 'https://pictures.greengrocer.test/shelf/../x.jpg')).toBe(false);
    expect(isPicture(null, ok)).toBe(false);
  });
});
