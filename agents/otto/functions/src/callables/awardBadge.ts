import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { ZodError } from 'zod';
import { REGION, getDb } from '../lib/runtime';
import { requireDevice } from '../lib/auth';
import { toHttpsError } from '../lib/errors';
import { awardBadgeCore } from '../services/badges';

/**
 * Award the child a badge from the server-side catalog (services/badges.ts) — the kiosk calls it when a
 * puzzle chapter is finished. Idempotent. Device is read-only on `badges` in rules; this is the
 * sanctioned write path.
 */
export const awardBadge = onCall({ region: REGION }, async (request) => {
  await requireDevice(request.auth);
  try {
    const { awarded, badge } = await awardBadgeCore(getDb(), request.data, new Date());
    return { awarded, badge: { ...badge, awardedAt: badge.awardedAt instanceof Date ? badge.awardedAt.toISOString() : badge.awardedAt } };
  } catch (err) {
    if (err instanceof ZodError) throw new HttpsError('invalid-argument', 'Unknown badge.');
    throw toHttpsError(err);
  }
});
