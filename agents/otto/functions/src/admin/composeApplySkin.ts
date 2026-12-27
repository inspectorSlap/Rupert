/**
 * Admin endpoint — compose a skin from an uploaded image AND apply it live (writes
 * appConfig/skin). The full loop: image → sonnet-5-5 plan (the lens) → crop/flip/encode →
 * skin doc → the kiosk re-themes. Use composeSkinTest instead for a dry run that returns the
 * plan without touching the live skin.
 *
 * Auth: shared secret in `x-otto-admin-key` (service-to-service, like the other admin APIs).
 * Binds HOLONOGRAPH_AGENT_TOKEN so composeSkin can reach the lens, and holds no provider key.
 * Prereq for a DEPLOYED call: the contract routes otto.skin-compose-v1. Locally, the dev probe
 * (src/scripts/compose-apply-probe.ts) exercises the same core against the emulator.
 */
import { onRequest, type Request } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import type { Response } from 'express';
import { REGION, SECRETS, getDb } from '../lib/runtime';
import { authorized } from './adminAuth';
import { VisionInputError } from '../swarm/vision-image';
import { composeAndApply, type MediaType } from '../swarm/compose-apply';

const OPTS = { region: REGION, secrets: ['OTTO_ADMIN_KEY', SECRETS.lens], memory: '512MiB' as const, concurrency: 1 };
const MEDIA = new Set<MediaType>(['image/jpeg', 'image/png', 'image/webp']);

export const composeApplySkin = onRequest(OPTS, async (req: Request, res: Response) => {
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
  if (!imageB64 || !MEDIA.has(mediaType as MediaType)) {
    res.status(400).json({ ok: false, error: 'imageB64 + mediaType (image/jpeg|png|webp) required' });
    return;
  }
  try {
    const r = await composeAndApply(getDb(), {
      imageB64,
      mediaType: mediaType as MediaType,
      runMode: body?.runMode ?? 'production',
    });
    // Don't echo the (large) graphic data-URLs — summarize them.
    res.json({
      ok: true,
      applied: r.applied,
      reason: r.reason,
      skinId: r.applied ? 'custom' : null,
      graphics: r.doc?.graphics.map((g) => ({ slot: g.slot, bytes: g.src.length })) ?? [],
      companionReason: r.companionReason,
      plan: r.plan,
    });
  } catch (err) {
    if (err instanceof VisionInputError) {
      res.status(err.status).json({ ok: false, error: err.message });
      return;
    }
    logger.error('composeApplySkin failed', err instanceof Error ? err.message : String(err));
    res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'compose failed' });
  }
});
