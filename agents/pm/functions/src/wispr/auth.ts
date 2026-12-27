import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { WISPR_MCP_URL } from './mcp-client';
import { settings } from '../profile/settings';

export const WISPR_AUTH_SERVER = 'https://mcp-auth.wisprflow.com';
export const WISPR_CALLBACK_URL = settings.deployment.wisprCallbackUrl;
export const WISPR_CONNECTION_DOC = 'wisprConnection/current';
const SCOPE = 'openid offline_access';
const SIGN_IN_TTL_MS = 15 * 60_000;
const LEASE_MS = 30_000;
const LEASE_WAIT_MS = 15_000;
const EARLY_EXPIRY_MS = 5 * 60_000;

type Fetch = typeof fetch;

interface Sealed { iv: string; tag: string; data: string }

export interface WisprConnection {
  status:           'connected' | 'pending' | 'disconnected';
  clientId?:        string;
  clientRedirect?:  string;
  refreshToken?:    Sealed;
  signIn?:          { state: string; verifier: Sealed; expiresAtMs: number } | null;
  connectedAtMs?:   number;
  lastRefreshAtMs?: number;
  lastError?:       string | null;
  lease?:           { owner: string; until: number } | null;
}

export class WisprNotConnected extends Error {
  constructor(detail: string) { super(`Wispr is not connected: ${detail}`); this.name = 'WisprNotConnected'; }
}

function key(): Buffer {
  const raw = process.env.WISPR_TOKEN_KEY?.trim();
  if (!raw) throw new Error('Missing WISPR_TOKEN_KEY');
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('WISPR_TOKEN_KEY must be 32 bytes, base64');
  return k;
}

export function seal(plain: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function unseal(sealed: Sealed): string {
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function postForm(fetchImpl: Fetch, form: Record<string, string>): Promise<{ status: number; body: any }> {
  const res = await fetchImpl(`${WISPR_AUTH_SERVER}/oauth2/token`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { error: 'unparseable', error_description: text.slice(0, 200) }; }
  return { status: res.status, body };
}

async function registerClient(fetchImpl: Fetch): Promise<string> {
  const res = await fetchImpl(`${WISPR_AUTH_SERVER}/oauth2/register`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({
      client_name: 'Rupert PM',
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      redirect_uris: [WISPR_CALLBACK_URL],
      scope: SCOPE,
    }),
  });
  const body = await res.json().catch(() => ({})) as { client_id?: string; error_description?: string };
  if (!res.ok || !body.client_id) throw new Error(`Wispr client registration failed: ${body.error_description ?? res.status}`);
  return body.client_id;
}

const ref = () => db.doc(WISPR_CONNECTION_DOC);

export async function startWisprConnect(fetchImpl: Fetch = fetch): Promise<{ url: string; expiresAtMs: number }> {
  const current = (await ref().get()).data() as WisprConnection | undefined;
  const clientId = current?.clientId && current.clientRedirect === WISPR_CALLBACK_URL
    ? current.clientId : await registerClient(fetchImpl);
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(24));
  const expiresAtMs = Date.now() + SIGN_IN_TTL_MS;
  const url = new URL(`${WISPR_AUTH_SERVER}/oauth2/authorize`);
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: clientId, redirect_uri: WISPR_CALLBACK_URL, scope: SCOPE, state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
    resource: WISPR_MCP_URL,
  })) url.searchParams.set(k, v);
  await ref().set({
    clientId, clientRedirect: WISPR_CALLBACK_URL,
    signIn: { state, verifier: seal(verifier), expiresAtMs },
    status: current?.refreshToken ? current.status : 'pending',
  }, { merge: true });
  return { url: url.toString(), expiresAtMs };
}

export async function completeWisprConnect(query: { code?: string; state?: string; error?: string; error_description?: string }, fetchImpl: Fetch = fetch): Promise<'connected' | string> {
  const signIn = await db.runTransaction(async tx => {
    const doc = (await tx.get(ref())).data() as WisprConnection | undefined;
    const pending = doc?.signIn;
    if (!pending || !query.state || pending.state !== query.state) return null;
    tx.update(ref(), { signIn: null });
    return pending.expiresAtMs > Date.now() ? { verifier: unseal(pending.verifier), clientId: doc!.clientId! } : null;
  });
  if (!signIn) return 'This sign-in link is unknown, used or expired. Start again from the dashboard.';
  if (query.error || !query.code) return `Wispr did not sign in: ${query.error_description ?? query.error ?? 'no code'}`;
  const { status, body } = await postForm(fetchImpl, {
    grant_type: 'authorization_code', code: query.code, redirect_uri: WISPR_CALLBACK_URL,
    client_id: signIn.clientId, code_verifier: signIn.verifier, resource: WISPR_MCP_URL,
  });
  if (status !== 200 || !body.refresh_token) {
    const detail = body.error_description ?? body.error ?? (status === 200 ? 'no refresh token (offline access not granted)' : `HTTP ${status}`);
    await ref().update({ lastError: `sign-in failed: ${detail}` });
    return `Wispr sign-in failed: ${detail}`;
  }
  await ref().set({
    status: 'connected', refreshToken: seal(body.refresh_token),
    connectedAtMs: Date.now(), lastRefreshAtMs: Date.now(), lastError: null, lease: null,
  }, { merge: true });
  remember(body.access_token, Number(body.expires_in ?? 0));
  logger.info('Wispr connected');
  return 'connected';
}

let cached: { token: string; expiresAtMs: number } | null = null;

function remember(token: string | undefined, expiresInSec: number) {
  cached = token && expiresInSec > 0 ? { token, expiresAtMs: Date.now() + expiresInSec * 1000 - EARLY_EXPIRY_MS } : null;
}

export function _resetWisprTokenCache() { cached = null; }

export function forgetWisprAccessToken() { cached = null; }

export async function getWisprAccessToken(fetchImpl: Fetch = fetch, sleep = (ms: number) => new Promise(r => setTimeout(r, ms))): Promise<string> {
  if (cached && cached.expiresAtMs > Date.now()) return cached.token;
  const owner = randomUUID();
  const deadline = Date.now() + LEASE_WAIT_MS;
  for (;;) {
    const claim = await db.runTransaction(async tx => {
      const doc = (await tx.get(ref())).data() as WisprConnection | undefined;
      if (!doc?.refreshToken || doc.status === 'disconnected') return { refused: doc?.lastError ?? 'not signed in' };
      if (doc.lease && doc.lease.until > Date.now()) return { busy: true as const };
      tx.update(ref(), { lease: { owner, until: Date.now() + LEASE_MS } });
      return { clientId: doc.clientId!, refreshToken: unseal(doc.refreshToken) };
    });
    if ('refused' in claim) throw new WisprNotConnected(String(claim.refused));
    if ('busy' in claim) {
      if (Date.now() > deadline) throw new Error('Wispr token refresh is held by another instance');
      await sleep(1000);
      continue;
    }
    let result: { status: number; body: any };
    try {
      result = await postForm(fetchImpl, { grant_type: 'refresh_token', refresh_token: claim.refreshToken, client_id: claim.clientId });
    } catch (err) {
      await ref().update({ lease: null, lastError: `refresh request failed: ${(err as Error).message}` });
      throw err;
    }
    const { status, body } = result;
    if (status === 200 && body.access_token) {
      await ref().update({
        lease: null, lastRefreshAtMs: Date.now(), lastError: null,
        ...(body.refresh_token ? { refreshToken: seal(body.refresh_token) } : {}),
      });
      remember(body.access_token, Number(body.expires_in ?? 0));
      return body.access_token;
    }
    const dead = body.error === 'invalid_grant';
    const detail = `${body.error ?? `HTTP ${status}`}${body.error_description ? `: ${body.error_description}` : ''}`;
    await ref().update({ lease: null, lastError: detail, ...(dead ? { status: 'disconnected' } : {}) });
    if (dead) throw new WisprNotConnected(detail);
    throw new Error(`Wispr token refresh failed: ${detail}`);
  }
}

export async function wisprConnectionStatus(): Promise<{
  status: WisprConnection['status'] | 'never'; connectedAtMs?: number; lastRefreshAtMs?: number; lastError?: string | null;
}> {
  const doc = (await ref().get()).data() as WisprConnection | undefined;
  if (!doc) return { status: 'never' };
  return { status: doc.status, connectedAtMs: doc.connectedAtMs, lastRefreshAtMs: doc.lastRefreshAtMs, lastError: doc.lastError ?? null };
}
