// ─── render-skin — the mechanical image step (crop / flip / encode) ──────────────
//
// Server-side. Crop the subject to the composer's bbox, BAKE the "face into
// the screen" flip, shrink to a background-friendly size, and return a webp data-URL.
//
// The hero travels INSIDE the skin doc as a data-URL rather than via a Storage bucket: the
// asset is then atomic with its palette, needs no bucket/rules/CORS/cleanup, and a single
// recessive hero sits comfortably under Firestore's ~1 MB doc ceiling. (If skins ever grow
// multiple large graphics, move the biggest to Storage and keep this shape — the kiosk just
// reads `src`, data-URL or https alike.)

import sharp from 'sharp';
import { bboxToRect } from './skin-doc';
import type { SkinPlan } from './compose-skin';

const HERO_MAX = 1000; // longest edge — plenty for a dimmed, masked backdrop
const MAX_B64 = 760_000; // base64 length cap — keeps the whole doc well under 1 MB

/** Crop the subject out of `image` per the plan, bake the flip, and return a webp data-URL. */
export async function renderHeroDataUrl(image: Buffer, plan: SkinPlan): Promise<string> {
  const meta = await sharp(image, { failOn: 'none' }).metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!W || !H) throw new Error('render-skin: could not read image dimensions');

  const rect = bboxToRect(plan.subject.bbox, W, H);

  const pipeline = (): ReturnType<typeof sharp> => {
    let p = sharp(image, { failOn: 'none' }).extract(rect);
    if (plan.placement.flip) p = p.flop(); // flop = horizontal mirror → subject faces inward
    return p.resize({ width: HERO_MAX, height: HERO_MAX, fit: 'inside', withoutEnlargement: true });
  };

  // Encode, stepping quality down until the data-URL fits the doc budget (a recessive hero
  // at q82 is normally well under it — the lower steps are just a safety net).
  for (const quality of [82, 72, 62, 50]) {
    const buf = await pipeline().webp({ quality, effort: 4 }).toBuffer();
    const b64 = buf.toString('base64');
    if (b64.length <= MAX_B64) return `data:image/webp;base64,${b64}`;
  }

  // Still too big (rare: a huge, busy crop) — downscale hard and accept lower quality.
  let hard = sharp(image, { failOn: 'none' }).extract(rect);
  if (plan.placement.flip) hard = hard.flop();
  const buf = await hard
    .resize({ width: 680, height: 680, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 46, effort: 4 })
    .toBuffer();
  return `data:image/webp;base64,${buf.toString('base64')}`;
}
