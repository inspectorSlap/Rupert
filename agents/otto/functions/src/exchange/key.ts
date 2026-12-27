// Otto's exchange key and webhook secret, read at run time, and their rotation. Ported from Life's
// exchange/key.ts.
//
// A secret bound to a function is pinned to the version that existed when the function deployed, so a rotated
// key would only take effect on the next deploy. Instead Otto reads SWARM_API_KEY and
// SWARM_WEBHOOK_SECRET from Secret Manager at run time, cached for KEY_CACHE_MS. The deploy-bound value stays
// as the fallback if Secret Manager can't be read: after a rotation it is the PREVIOUS key, which the exchange
// still accepts for its grace window (the exchange's DEFAULT_GRACE_HOURS, far longer than KEY_CACHE_MS).
//
// Rotation is the exchange's two phases (agents/exchange/functions/src/keys.ts): rotateKey with the current
// key mints a pending key and webhook secret; Otto adds them as new secret versions; confirmKey with the new
// key makes it current. Secret Manager's own rotation schedule on SWARM_API_KEY triggers it, through
// the swarm-key-rotation topic (exchangeKeyRotation in index.ts), so no clock lives in this code.
import { GoogleAuth } from 'google-auth-library';
import { logger } from 'firebase-functions/v2';
import { settings } from '../profile/settings';
import { EXCHANGE_URL } from './url';

export const KEY_SECRET = 'SWARM_API_KEY';
export const WEBHOOK_SECRET = 'SWARM_WEBHOOK_SECRET';
/** How long a read key is reused. Must stay far below the exchange's grace window. */
export const KEY_CACHE_MS = 5 * 60_000;
/** A webhook secret that doesn't match triggers at most one fresh read per this long (a forged header can't make Otto hammer Secret Manager). */
export const WEBHOOK_REFRESH_MS = 30_000;
const CONFIRM_ATTEMPTS = 3;

const project = (): string => process.env['GCLOUD_PROJECT'] ?? process.env['GOOGLE_CLOUD_PROJECT'] ?? settings.projectId;
const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

export interface SecretStore {
  /** The newest ENABLED versions' values, newest first, at most `n`. */
  latest(secret: string, n: number): Promise<string[]>;
  /** Adds an enabled version; returns its resource name. */
  add(secret: string, value: string): Promise<string>;
  disable(version: string): Promise<void>;
}

async function sm(path: string, init: RequestInit = {}): Promise<any> {
  const token = await auth.getAccessToken();
  const res = await fetch(`https://secretmanager.googleapis.com/v1/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`Secret Manager ${init.method ?? 'GET'} ${path.split('/').slice(-2).join('/')}: HTTP ${res.status}`);
  return res.json();
}

async function enabledVersions(secret: string): Promise<{ name: string; createTime: string }[]> {
  const out: { name: string; createTime: string }[] = [];
  let page = '';
  do {
    const r = await sm(`projects/${project()}/secrets/${secret}/versions?filter=state:ENABLED&pageSize=25${page ? `&pageToken=${page}` : ''}`);
    out.push(...(r.versions ?? []));
    page = r.nextPageToken ?? '';
  } while (page);
  return out.sort((a, b) => b.createTime.localeCompare(a.createTime));
}

export const secretManager: SecretStore = {
  async latest(secret, n) {
    const versions = (await enabledVersions(secret)).slice(0, n);
    const values = await Promise.all(versions.map(async (v) => {
      const r = await sm(`${v.name}:access`);
      return Buffer.from(r.payload?.data ?? '', 'base64').toString('utf8').trim();
    }));
    return values.filter(Boolean);
  },
  async add(secret, value) {
    const r = await sm(`projects/${project()}/secrets/${secret}:addVersion`, { method: 'POST', body: JSON.stringify({ payload: { data: Buffer.from(value).toString('base64') } }) });
    return String(r.name);
  },
  async disable(version) {
    await sm(`${version}:disable`, { method: 'POST', body: '{}' });
  },
};

type Cached = { values: string[]; at: number };
const cache = new Map<string, Cached>();

/** Only a deployed function (Cloud Run sets K_SERVICE) reads Secret Manager; tests and local scripts use the bound value. */
const deployed = (): boolean => !!process.env['K_SERVICE'];

async function read(secret: string, n: number, store: SecretStore, fresh = false): Promise<string[]> {
  if (store === secretManager && !deployed()) { const b = (process.env[secret] ?? '').trim(); return b ? [b] : []; }
  const c = cache.get(secret);
  if (!fresh && c && Date.now() - c.at < KEY_CACHE_MS) return c.values;
  try {
    const values = await store.latest(secret, n);
    if (values.length) { cache.set(secret, { values, at: Date.now() }); return values; }
  } catch (e: any) {
    logger.warn('exchange secret read failed; using the deploy-bound value', { secret, err: e?.message });
  }
  const bound = (process.env[secret] ?? '').trim();
  return bound ? [bound] : [];
}

/** Otto's current exchange key. Throws when there is none at all (unbound and unreadable). */
export async function exchangeApiKey(store: SecretStore = secretManager): Promise<string> {
  const [key] = await read(KEY_SECRET, 1, store);
  if (!key) throw new Error(`${KEY_SECRET} is neither readable from Secret Manager nor bound to this function`);
  return key;
}

const lastWebhookRefresh = { at: 0 };
/** The webhook secrets Otto accepts from the exchange: the newest and the one before it (a rotation in flight).
 *  An unknown header gets one fresh read, rate-limited, before it is refused. */
export async function acceptedWebhookSecrets(incoming: string | undefined, store: SecretStore = secretManager): Promise<string[]> {
  const known = await read(WEBHOOK_SECRET, 2, store);
  if (!incoming || known.includes(incoming.trim()) || Date.now() - lastWebhookRefresh.at < WEBHOOK_REFRESH_MS) return known;
  lastWebhookRefresh.at = Date.now();
  return read(WEBHOOK_SECRET, 2, store, true);
}

export function forgetCachedSecrets(): void { cache.clear(); lastWebhookRefresh.at = 0; }

export interface RotationDeps { store?: SecretStore; fetchFn?: typeof fetch }

/** Rotate Otto's exchange key and webhook secret: rotate, store, confirm. Safe to repeat. */
export async function rotateExchangeKey(deps: RotationDeps = {}): Promise<{ agentId: string; previousValidUntil?: string }> {
  const store = deps.store ?? secretManager;
  const doFetch = deps.fetchFn ?? fetch;
  const current = await exchangeApiKey(store);
  const r = await doFetch(`${EXCHANGE_URL}/rotateKey`, { method: 'POST', headers: { 'x-swarm-api-key': current, 'content-type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error(`rotateKey: HTTP ${r.status}`);
  const minted = (await r.json()) as { agentId: string; apiKey: string; webhookSecret: string | null };
  // Store, then confirm. Until the confirm lands, the new key is a version the exchange doesn't accept yet, so a
  // confirm that keeps failing rolls the stored versions back: Otto never runs on an unconfirmed key, and its
  // current key is untouched at the exchange.
  const added: { secret: string; before: string | undefined; version: string }[] = [];
  if (minted.webhookSecret) {
    const [before] = await store.latest(WEBHOOK_SECRET, 1);
    added.push({ secret: WEBHOOK_SECRET, before, version: await store.add(WEBHOOK_SECRET, minted.webhookSecret) });
  }
  added.push({ secret: KEY_SECRET, before: current, version: await store.add(KEY_SECRET, minted.apiKey) });
  forgetCachedSecrets();
  let done: { agentId: string; previousValidUntil?: string } | null = null;
  let lastErr = '';
  for (let attempt = 0; attempt < CONFIRM_ATTEMPTS && !done; attempt++) {
    try {
      const c = await doFetch(`${EXCHANGE_URL}/confirmKey`, { method: 'POST', headers: { 'x-swarm-api-key': minted.apiKey, 'content-type': 'application/json' }, body: '{}' });
      if (c.ok) done = (await c.json()) as { agentId: string; previousValidUntil?: string };
      else lastErr = `HTTP ${c.status}`;
    } catch (e: any) { lastErr = e?.message ?? String(e); }
  }
  if (!done) {
    // The old value goes back on top before the new one is disabled: a deploy binds `latest`, which is the newest version even
    // when it is disabled, so disabling alone would make the next deploy fail (2026-12-13).
    for (const a of added) {
      if (a.before) await store.add(a.secret, a.before);
      await store.disable(a.version);
    }
    forgetCachedSecrets();
    throw new Error(`confirmKey failed (${lastErr}); the old values were put back and Otto keeps its current key`);
  }
  forgetCachedSecrets();
  // Older versions stay enabled. A function is bound to the version it was deployed with, and Cloud Run won't start it once that
  // one is disabled; the exchange has already stopped accepting the key in it (2026-12-13: this used to keep only the newest two).
  logger.info('exchange key rotated', { agentId: done.agentId, previousValidUntil: done.previousValidUntil });
  return done;
}
