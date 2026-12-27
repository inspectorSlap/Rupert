import { timingSafeEqual } from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { logger } from 'firebase-functions/v2';

const SECRET = 'BRIDGE_APP_SECRET';

export const BRIDGE_CACHE_MS = 5 * 60_000;

export const BRIDGE_REFRESH_MS = 30_000;

export const BRIDGE_LOG = 'bridge secret accepted';

export type ReadVersion = (version: string) => Promise<{ value: string; version: number } | null>;

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
const fromSecretManager: ReadVersion = async (version) => {
  const project = process.env['GCLOUD_PROJECT'] ?? process.env['GOOGLE_CLOUD_PROJECT'] ?? '';
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${SECRET}/versions/${version}:access`,
    { headers: { Authorization: `Bearer ${await auth.getAccessToken()}` }, signal: AbortSignal.timeout(5_000) });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { name: string; payload?: { data?: string } };
  return { value: Buffer.from(body.payload?.data ?? '', 'base64').toString('utf8').trim(), version: Number(body.name.split('/').pop()) };
};

let cached: { values: string[]; at: number } | null = null;
let refreshedAt = 0;
export function forgetBridgeSecrets(): void { cached = null; refreshedAt = 0; }

async function accepted(read: ReadVersion | null, fresh: boolean): Promise<string[]> {
  if (read && !fresh && cached && Date.now() - cached.at < BRIDGE_CACHE_MS) return cached.values;
  if (read) {
    try {
      const newest = await read('latest');
      if (!newest?.value) throw new Error('the newest version is not readable');
      const before = newest.version > 1 ? await read(String(newest.version - 1)) : null;
      cached = { values: [newest.value, before?.value ?? ''].filter(Boolean), at: Date.now() };
      return cached.values;
    } catch (e: any) {
      logger.warn('bridge secret read failed; using the last known value', { err: e?.message });
      if (cached) return cached.values;
    }
  }
  return [(process.env[SECRET] ?? '').trim()].filter(Boolean);
}

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function isBridgeAuthed(
  req: { headers: { authorization?: string } },
  read: ReadVersion | null = process.env['K_SERVICE'] ? fromSecretManager : null,
): Promise<boolean> {
  const given = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!given) return false;
  let at = (await accepted(read, false)).findIndex((v) => same(v, given));
  if (at < 0 && read && Date.now() - refreshedAt >= BRIDGE_REFRESH_MS) {
    refreshedAt = Date.now();
    at = (await accepted(read, true)).findIndex((v) => same(v, given));
  }
  if (at < 0) return false;
  logger.info(BRIDGE_LOG, { secret: at === 0 ? 'newest' : 'previous' });
  return true;
}
