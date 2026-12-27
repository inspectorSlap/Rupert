// ─── companion-render — trim + shrink the vetted companion into a corner graphic ─────
//
// The corner slot is small and truly dead space, so the companion can sit fairly bold. We
// trim the (transparent) border to a tight cutout, shrink it, and encode a small webp with
// alpha preserved — a data-URL that rides inside the skin doc alongside the hero.

import sharp from 'sharp';

const MAX_EDGE = 420; // the corner slot is small
const MAX_B64 = 300_000;

/** Render the vetted companion to a small webp data-URL (alpha preserved for a clean cutout). */
export async function renderCompanionDataUrl(image: Buffer): Promise<string> {
  const sized = sharp(image, { failOn: 'none' })
    .trim()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true });
  for (const quality of [84, 72, 60]) {
    const buf = await sized.clone().webp({ quality, effort: 4, alphaQuality: 90 }).toBuffer();
    const b64 = buf.toString('base64');
    if (b64.length <= MAX_B64) return `data:image/webp;base64,${b64}`;
  }
  const buf = await sharp(image, { failOn: 'none' })
    .trim()
    .resize({ width: 300, height: 300, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 50 })
    .toBuffer();
  return `data:image/webp;base64,${buf.toString('base64')}`;
}
