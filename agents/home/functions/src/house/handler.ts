// The house endpoint, transport-free. The house always dials out: the Pi calls this, and nothing here calls the house.
// One row per address of Rupert-Surfaces docs/integration/ruperthome-agent-guide.md; a new one is a new row.
import { createHash } from 'node:crypto';
import { MAX_BUNDLE_BYTES, MAX_TOPICS, type TopicEnvelope } from '../contracts/home-data-v1';
import { ChangeSchema, ChangesSchema, MAX_CHANGE_BYTES, type Change, type Result } from '../contracts/house-groceries-v1';
import { CartLetterSchema, MAX_CART_LETTER, rowsOf, type Call, type CartRead } from '../groceries/cart';
import { MAX_RECIPES_BYTES, RecipesLetterSchema, type RecipesLetter } from '../contracts/house-recipes-v1';
import type { Channel } from './credentials';

export interface HouseRequest { method: string; path: string; authorization?: string; ifNoneMatch?: string; body?: string }
export interface HouseResponse { status: number; headers: Record<string, string>; body: string }

export interface HouseDeps {
  authorize: (authorization: string | undefined, channel: Channel) => Promise<string | null>;
  publications: () => Promise<TopicEnvelope[]>;
  /** The groceries feed as it was last kept, and acting on what a person changed. */
  groceries: () => Promise<string>;
  /** The past orders as they were last kept; null when there are none. */
  orders: () => Promise<string | null>;
  change: (changes: Change[]) => Promise<Result[]>;
  /** A read of the Instacart cart from the cart task, and the cart call to make next. */
  cart: (read: CartRead) => Promise<Call | null>;
  /** What the house has for recipes now; answers with the ids whose whole recipe to send next. */
  recipes: (letter: RecipesLetter) => Promise<string[]>;
  noteContact: (home: string) => Promise<void>;
}

const PRIVATE = { 'Cache-Control': 'private, no-store' };
const refuse = (status: number, error: string, headers: Record<string, string> = {}): HouseResponse =>
  ({ status, headers: { ...PRIVATE, 'Content-Type': 'application/json; charset=utf-8', ...headers }, body: JSON.stringify({ error }) });

const JSON_TYPE = { 'Content-Type': 'application/json; charset=utf-8' };
/** A body with a strong ETag, so an unchanged poll costs a 304. */
function tagged(body: string, ifNoneMatch?: string): HouseResponse {
  const etag = `"${createHash('sha256').update(body).digest('base64url')}"`;
  const seen = (ifNoneMatch ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (seen.includes(etag)) return { status: 304, headers: { ...PRIVATE, ETag: etag }, body: '' };
  return { status: 200, headers: { ...PRIVATE, ...JSON_TYPE, ETag: etag }, body };
}

/** One fetch: every topic. */
export function homeDataResponse(topics: TopicEnvelope[], ifNoneMatch?: string): HouseResponse {
  const body = JSON.stringify({ version: 1, topics });
  if (topics.length > MAX_TOPICS || Buffer.byteLength(body, 'utf8') > MAX_BUNDLE_BYTES) throw new Error('home-data: bundle over its limit');
  return tagged(body, ifNoneMatch);
}

async function takeChanges(req: HouseRequest, deps: HouseDeps): Promise<HouseResponse> {
  const raw = req.body ?? '';
  if (Buffer.byteLength(raw, 'utf8') > MAX_CHANGE_BYTES) return refuse(413, 'too large');
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return refuse(400, 'not json'); }
  const said = ChangesSchema.safeParse(body);
  if (!said.success) return refuse(400, 'not changes we know');
  // One we don't know will never work, so it is refused by itself: a 400 would hold up every change behind it.
  const read = said.data.changes.map((c) => ({ id: c.id, change: ChangeSchema.safeParse(c).data }));
  const known = read.flatMap((r) => r.change ?? []), done = new Map((known.length ? await deps.change(known) : []).map((r) => [r.id, r]));
  const results = read.map((r): Result => done.get(r.id) ?? { id: r.id, state: 'refused', reason: 'invalid' });
  return { status: 200, headers: { ...PRIVATE, ...JSON_TYPE }, body: JSON.stringify({ version: 1, results }) };
}

/** The cart task's read. Its answer is the one cart call to make now, or null. Nothing of the read is logged. */
async function takeCart(req: HouseRequest, deps: HouseDeps): Promise<HouseResponse> {
  const raw = req.body ?? '';
  if (Buffer.byteLength(raw, 'utf8') > MAX_CART_LETTER) return refuse(413, 'too large');
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return refuse(400, 'not json'); }
  const said = CartLetterSchema.safeParse(body);
  if (!said.success) return refuse(400, 'not a cart we know');
  const read: CartRead = 'items' in said.data ? { run: said.data.run, items: rowsOf(said.data.items) } : { run: said.data.run, failed: said.data.failed };
  const call = await deps.cart(read);
  return { status: 200, headers: { ...PRIVATE, ...JSON_TYPE }, body: JSON.stringify({ version: 1, call }) };
}

async function takeRecipes(req: HouseRequest, deps: HouseDeps): Promise<HouseResponse> {
  const raw = req.body ?? '';
  if (Buffer.byteLength(raw, 'utf8') > MAX_RECIPES_BYTES) return refuse(413, 'too large');
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return refuse(400, 'not json'); }
  const said = RecipesLetterSchema.safeParse(body);
  if (!said.success) return refuse(400, 'not recipes we know');
  return { status: 200, headers: { ...PRIVATE, ...JSON_TYPE }, body: JSON.stringify({ version: 1, want: await deps.recipes(said.data) }) };
}

type Handle = (req: HouseRequest, deps: HouseDeps) => Promise<HouseResponse>;
const ROUTES: { path: string; channel: Channel; methods: Record<string, Handle> }[] = [
  { path: '/home-data', channel: 'home-data', methods: { GET: async (req, deps) => homeDataResponse(await deps.publications(), req.ifNoneMatch) } },
  { path: '/groceries', channel: 'groceries', methods: { GET: async (req, deps) => tagged(await deps.groceries(), req.ifNoneMatch), POST: takeChanges } },
  { path: '/cart', channel: 'cart', methods: { POST: takeCart } },
  { path: '/recipes', channel: 'recipes', methods: { POST: takeRecipes } },
  { path: '/groceries/orders', channel: 'groceries', methods: { GET: async (req, deps) => { const body = await deps.orders(); return body === null ? refuse(404, 'no orders') : tagged(body, req.ifNoneMatch); } } },
];

export async function handleHouse(req: HouseRequest, deps: HouseDeps): Promise<HouseResponse> {
  const route = ROUTES.find((r) => r.path === req.path);
  if (!route) return refuse(404, 'not found');
  const handle = Object.hasOwn(route.methods, req.method) ? route.methods[req.method] : undefined;
  if (!handle) return refuse(405, 'method not allowed', { Allow: Object.keys(route.methods).join(', ') });
  const home = await deps.authorize(req.authorization, route.channel);
  if (!home) return refuse(401, 'unauthorized', { 'WWW-Authenticate': 'Bearer' });
  const res = await handle(req, deps);
  await deps.noteContact(home).catch(() => undefined);   // health bookkeeping never costs the house its data
  return res;
}
