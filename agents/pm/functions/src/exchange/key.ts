import { GoogleAuth } from 'google-auth-library';
import * as logger from 'firebase-functions/logger';
import { EXCHANGE_URL } from './url';
import { settings } from '../profile/settings';

export const KEY_SECRET = 'SWARM_API_KEY';
export const WEBHOOK_SECRET = 'SWARM_WEBHOOK_SECRET';
export const KEY_CACHE_MS = 5 * 60_000;
export const WEBHOOK_REFRESH_MS = 30_000;
const CONFIRM_ATTEMPTS = 3;

const project = (): string => process.env['GCLOUD_PROJECT'] ?? process.env['GOOGLE_CLOUD_PROJECT'] ?? settings.deployment.projectId;
const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

export interface SecretStore {
  latest(secret: string, n: number): Promise<string[]>;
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

export async function exchangeApiKey(store: SecretStore = secretManager): Promise<string> {
  const [key] = await read(KEY_SECRET, 1, store);
  if (!key) throw new Error(`${KEY_SECRET} is neither readable from Secret Manager nor bound to this function`);
  return key;
}

const lastWebhookRefresh = { at: 0 };
export async function acceptedWebhookSecrets(incoming: string | undefined, store: SecretStore = secretManager): Promise<string[]> {
  const known = await read(WEBHOOK_SECRET, 2, store);
  if (!incoming || known.includes(incoming.trim()) || Date.now() - lastWebhookRefresh.at < WEBHOOK_REFRESH_MS) return known;
  lastWebhookRefresh.at = Date.now();
  return read(WEBHOOK_SECRET, 2, store, true);
}

export function forgetCachedSecrets(): void { cache.clear(); lastWebhookRefresh.at = 0; }

export interface RotationDeps { store?: SecretStore; fetchFn?: typeof fetch }

export async function rotateExchangeKey(deps: RotationDeps = {}): Promise<{ agentId: string; previousValidUntil?: string }> {
  const store = deps.store ?? secretManager;
  const doFetch = deps.fetchFn ?? fetch;
  const current = await exchangeApiKey(store);
  const r = await doFetch(`${EXCHANGE_URL}/rotateKey`, { method: 'POST', headers: { 'x-swarm-api-key': current, 'content-type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error(`rotateKey: HTTP ${r.status}`);
  const minted = (await r.json()) as { agentId: string; apiKey: string; webhookSecret: string | null };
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
    for (const a of added) {
      if (a.before) await store.add(a.secret, a.before);
      await store.disable(a.version);
    }
    forgetCachedSecrets();
    throw new Error(`confirmKey failed (${lastErr}); the old values were put back and PM keeps its current key`);
  }
  forgetCachedSecrets();
  logger.info('exchange key rotated', { agentId: done.agentId, previousValidUntil: done.previousValidUntil });
  return done;
}
