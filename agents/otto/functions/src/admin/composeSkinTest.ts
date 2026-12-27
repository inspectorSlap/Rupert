/**
 * Admin test endpoint — fire sonnet-5-5's skin composition from a base64 image and return the
 * plan. For evaluating "can sonnet5 hack it" BEFORE the full pipeline (crop/flip/render) lands.
 * Returns the raw SkinPlan; applies nothing.
 *
 * Auth: shared secret in `x-otto-admin-key` (service-to-service, like the other admin APIs).
 * Binds HOLONOGRAPH_AGENT_TOKEN so composeSkin can reach the lens, and holds no provider key.
 * Prereq for a live call: the contract routes otto.skin-compose-v1.
 */
import { onRequest, type Request } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import type { Response } from 'express';
import { REGION, SECRETS } from '../lib/runtime';
import { authorized } from './adminAuth';
import { VisionInputError } from '../swarm/vision-image';
import { composeSkin } from '../swarm/compose-skin';

const OPTS = { region: REGION, secrets: ['OTTO_ADMIN_KEY', SECRETS.lens], memory: '512MiB' as const, concurrency: 1 };
const MEDIA = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const composeSkinTest = onRequest(OPTS, async (req: Request, res: Response) => {
  if (!authorized(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method not allowed' });
    return;
  }
  const body = req.body as { imageB64?: string; mediaType?: string; runMode?: 'production' | 'test' } | undefined;
  const imageB64 = typeof body?.imageB64 === 'string' ? body.imageB64 : '';
  const mediaType = typeof body?.mediaType === 'string' ? body.mediaType : '';
  if (!imageB64 || !MEDIA.has(mediaType)) {
    res.status(400).json({ ok: false, error: 'imageB64 + mediaType (image/jpeg|png|webp) required' });
    return;
  }
  try {
    const plan = await composeSkin(imageB64, mediaType as 'image/jpeg' | 'image/png' | 'image/webp', {
      runMode: body?.runMode ?? 'test',
    });
    res.json({ ok: true, plan });
  } catch (err) {
    if (err instanceof VisionInputError) {
      res.status(err.status).json({ ok: false, error: err.message });
      return;
    }
    logger.error('composeSkinTest failed', err instanceof Error ? err.message : String(err));
    res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'compose failed' });
  }
});
