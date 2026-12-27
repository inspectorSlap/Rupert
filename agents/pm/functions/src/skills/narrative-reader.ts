import * as logger from 'firebase-functions/logger';
import { settings } from '../profile/settings';

const SKILLS_BUCKET = settings.deployment.skillsBucket;
const CACHE_TTL_MS  = 5 * 60 * 1000;

interface CacheEntry {
  content:   string | null;
  fetchedAt: number;
}

const _cache = new Map<string, CacheEntry>();

export async function loadNarrativeSkill(narrativeId: string): Promise<string | null> {
  const gcsPath = `narrative/${narrativeId}.md`;
  const now     = Date.now();
  const cached  = _cache.get(gcsPath);

  if (cached && (now - cached.fetchedAt) < CACHE_TTL_MS) {
    return cached.content;
  }

  try {
    const { Storage } = await import('@google-cloud/storage');
    const file = new Storage().bucket(SKILLS_BUCKET).file(gcsPath);

    const [exists] = await file.exists();
    if (!exists) {
      logger.info('narrative-reader: skill file not found in bucket', { gcsPath });
      _cache.set(gcsPath, { content: null, fetchedAt: now });
      return null;
    }

    const [buf]   = await file.download();
    const content = buf.toString('utf-8');
    _cache.set(gcsPath, { content, fetchedAt: now });
    logger.info('narrative-reader: loaded narrative skill from GCS', { gcsPath, bytes: buf.length });
    return content;

  } catch (err: any) {
    logger.warn('narrative-reader: GCS read failed, proceeding without narrative context', {
      gcsPath, err: err?.message,
    });
    return null;
  }
}

export function invalidateNarrativeCache(narrativeId: string): void {
  _cache.delete(`narrative/${narrativeId}.md`);
}
