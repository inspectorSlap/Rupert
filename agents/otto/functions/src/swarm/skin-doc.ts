// ─── skin-doc — assemble the Firestore custom-skin document the kiosk applies ─────
//
// Pure + testable (no network, no sharp): a compose_skin plan plus a rendered hero
// data-URL in, the exact kiosk `Skin` shape out (+ a little provenance). The kiosk reads
// appConfig/skin and renders it through the SAME SkinFrame / getSkin / applySkin path the
// hand-authored skins use (Phase A) — so a composed skin and a built-in one are identical
// to the renderer.
//
// The emitted shape MUST match kiosk/src/lib/skins.ts `Skin` for the fields the kiosk reads
// (id / name / blurb / day / night / graphics[]). Extra fields (safe / composedAt / subject /
// companion) are provenance + control; the kiosk reads safe + composedAt and ignores the rest.

import { buildPalette, type Vars } from './skin-palette';
import type { SkinPlan } from './compose-skin';

/** One composed graphic, mirroring kiosk `SkinGraphic`. `flip` is always false here: the
 *  renderer BAKES placement.flip into the pixels, so the kiosk must not mirror again. */
export interface SkinGraphicDoc {
  slot: 'hero' | 'corner' | 'band';
  src: string; // webp data-URL
  flip: false;
  intensity: number;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
}

export interface CustomSkinDoc {
  id: 'custom';
  name: string;
  blurb: string;
  day: Vars;
  night: Vars;
  graphics: SkinGraphicDoc[];
  safe: true; // unsafe plans are never written; the kiosk also refuses safe === false
  composedAt: number; // epoch ms — the kiosk auto-applies a composed skin when this increases
  subject: SkinPlan['subject']; // provenance (kiosk ignores)
  companion: SkinPlan['companion'];
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const clampInt = (n: number, lo: number, hi: number): number => clamp(Math.round(n), lo, hi);

/** bbox (fractions 0–1, top-left origin) → a clamped integer pixel rect inside W×H. Shared by
 *  the sharp renderer; pure so it's unit-testable without the native binary. */
export function bboxToRect(
  bbox: SkinPlan['subject']['bbox'],
  W: number,
  H: number,
): { left: number; top: number; width: number; height: number } {
  const left = clampInt(bbox.x * W, 0, Math.max(0, W - 1));
  const top = clampInt(bbox.y * H, 0, Math.max(0, H - 1));
  const width = clampInt(bbox.w * W, 1, W - left);
  const height = clampInt(bbox.h * H, 1, H - top);
  return { left, top, width, height };
}

/** Hero intensity: honor the plan but keep a readable floor — 0.5 looked too faint on the
 *  wall (Phase A), so the hero zone is nudged up and floored while staying recessive. */
function graphicIntensity(slot: string, planIntensity: number): number {
  const i = Number.isFinite(planIntensity) ? planIntensity : 0.6;
  const boosted = slot === 'hero' ? i + 0.12 : i;
  return Math.round(clamp(boosted, 0.5, 0.82) * 100) / 100;
}

/** An optional, vetted companion cutout for a second (corner/band) slot. */
export interface CompanionGraphic {
  dataUrl: string;
  slot?: 'corner' | 'band';
  intensity?: number;
}

/** Assemble the custom-skin doc. `now` + `companion` are injectable so tests are deterministic
 *  and the companion stage (Step 2) is additive. */
export function buildSkinDoc(
  plan: SkinPlan,
  heroDataUrl: string,
  opts?: { now?: number; companion?: CompanionGraphic },
): CustomSkinDoc {
  const { day, night } = buildPalette(plan.palette);
  const blurb = plan.companion
    ? `with ${plan.companion.character}`
    : plan.subject.franchise ?? 'A skin made just for you';
  const graphics: SkinGraphicDoc[] = [
    {
      slot: plan.placement.slot,
      src: heroDataUrl,
      flip: false, // placement.flip is baked into the pixels by render-skin
      intensity: graphicIntensity(plan.placement.slot, plan.placement.intensity),
    },
  ];
  if (opts?.companion) {
    const slot = opts.companion.slot ?? 'corner';
    graphics.push({
      slot,
      src: opts.companion.dataUrl,
      flip: false,
      intensity: Math.round(clamp(opts.companion.intensity ?? 0.82, 0.5, 0.9) * 100) / 100,
    });
  }
  return {
    id: 'custom',
    name: (plan.name || plan.subject.label || 'Custom').slice(0, 40),
    blurb: blurb.slice(0, 48),
    day,
    night,
    graphics,
    safe: true,
    composedAt: opts?.now ?? Date.now(),
    subject: plan.subject,
    companion: plan.companion,
  };
}
