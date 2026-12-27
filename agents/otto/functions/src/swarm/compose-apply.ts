// ─── compose-apply — the end-to-end skin loop (image → live skin) ────────────────
//
// Server-side orchestration: an uploaded image → a sonnet-5-5 plan (via lensCall, the one
// sanctioned LLM egress) → crop/flip/encode the hero → OPTIONALLY grab + vet a
// companion → assemble the skin doc → write appConfig/skin. The kiosk's live listener on that
// doc then re-themes the whole wall. Shared by the admin endpoint (prod) and the dev probe.
//
// The companion stage (Step 2) is best-effort: the search + download is a plain image-API
// lookup that runs CLEAN from Otto (no lens — the lens is only for LLM calls), and only the
// safety VET is on-lens (lensCall). Any failure there just skips the companion; the hero
// skin still applies.

import type { Firestore } from 'firebase-admin/firestore';
import { composeSkin, type SkinPlan } from './compose-skin';
import { renderHeroDataUrl } from './render-skin';
import { buildSkinDoc, type CustomSkinDoc, type CompanionGraphic } from './skin-doc';
import { companionQuery, defaultSearchProvider, type SearchProvider } from './companion-search';
import { fetchImageSafely, isAllowedImageUrl } from './safe-image-fetch';
import { vetCompanion, type CompanionMedia } from './vet-companion';
import { renderCompanionDataUrl } from './companion-render';

export type MediaType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface ComposeApplyResult {
  applied: boolean;
  plan: SkinPlan;
  doc?: CustomSkinDoc;
  reason?: string;
  companionReason?: string; // why a companion was / wasn't added (observability)
}

/** How many search candidates to vet before giving up (bounds LLM cost — one vet per try). */
const MAX_CANDIDATES = 3;
/** The live custom-skin doc location. */
const SKIN_DOC = { collection: 'appConfig', id: 'skin' } as const;

/** Narrow a fetched content-type to the media set the vet/compose call accepts. */
function toMedia(contentType: string): CompanionMedia {
  if (contentType === 'image/png') return 'image/png';
  if (contentType === 'image/webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Best-effort companion grab: search → guarded download → on-lens vet → corner cutout.
 * Returns the graphic + a human reason, or null (with a reason) if none passed. Never throws.
 */
async function grabCompanion(
  search: SearchProvider,
  character: string,
  runMode?: 'production' | 'test',
): Promise<{ graphic: CompanionGraphic | null; reason: string }> {
  let urls: string[];
  try {
    urls = await search(companionQuery(character), 5);
  } catch (err) {
    return { graphic: null, reason: `search failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  let tried = 0;
  for (const url of urls) {
    if (tried >= MAX_CANDIDATES) break;
    if (!isAllowedImageUrl(url).ok) continue;
    tried++;
    try {
      const { buffer, contentType } = await fetchImageSafely(url);
      const verdict = await vetCompanion(buffer.toString('base64'), toMedia(contentType), character, { runMode });
      if (!verdict.ok) continue;
      const dataUrl = await renderCompanionDataUrl(buffer);
      return { graphic: { dataUrl, slot: 'corner', intensity: 0.82 }, reason: `added ${verdict.label}` };
    } catch {
      continue; // try the next candidate
    }
  }
  return { graphic: null, reason: tried ? 'no candidate passed the vet' : 'no usable candidates' };
}

export async function composeAndApply(
  db: Firestore,
  input: { imageB64: string; mediaType: MediaType; runMode?: 'production' | 'test' },
  deps?: { search?: SearchProvider | null },
): Promise<ComposeApplyResult> {
  const plan = await composeSkin(input.imageB64, input.mediaType, { runMode: input.runMode });

  // Apply a skin only on an explicit safe:true. Nothing checks the model's tool input against its
  // schema, so `safe` can arrive as the string "false" or be missing: anything but true is a refusal.
  // Leave the live skin untouched and report why — the caller surfaces it; nothing lands on the wall.
  if (plan.safe !== true) return { applied: false, plan, reason: 'plan marked unsafe' };

  const heroDataUrl = await renderHeroDataUrl(Buffer.from(input.imageB64, 'base64'), plan);

  // Optional companion (Step 2). Skipped silently when no character was recognized or no
  // search provider is configured (no key) — the hero skin still ships.
  let companion: CompanionGraphic | undefined;
  let companionReason: string | undefined;
  const search = deps && 'search' in deps ? deps.search : defaultSearchProvider();
  if (plan.companion && search) {
    const got = await grabCompanion(search, plan.companion.character, input.runMode);
    companion = got.graphic ?? undefined;
    companionReason = got.reason;
  } else if (plan.companion) {
    companionReason = 'no search provider configured';
  }

  const doc = buildSkinDoc(plan, heroDataUrl, { companion });
  // Full replace (no merge): a new skin wholly supersedes the previous custom skin.
  await db.collection(SKIN_DOC.collection).doc(SKIN_DOC.id).set(doc);
  return { applied: true, plan, doc, companionReason };
}
