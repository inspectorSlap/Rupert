// ─── vet-companion — is this downloaded image really the sidekick, and kid-safe? ─────
//
// The companion candidate comes from the open web, so before compositing it we vet it
// ON-lens — it's an LLM call, so it goes through the lens. We REUSE the existing,
// verified compose_skin call (intent 'otto-skin'): its `safe` flag is precisely "appropriate
// for this child", and its detected subject label/franchise confirms it's the expected
// character. So Step 2 needs NO new lens intent/surface. (Transparency is checked at render.)

import { composeSkin } from './compose-skin';

export type CompanionMedia = 'image/jpeg' | 'image/png' | 'image/webp';

export interface CompanionVerdict {
  ok: boolean;
  safe: boolean;
  matches: boolean;
  label: string;
  reason: string;
}

/** Loose identity match: the expected name appears in the detected label or franchise. */
export function labelMatches(subject: { label: string; franchise: string | null }, expected: string): boolean {
  const want = expected.trim().toLowerCase();
  if (!want) return false;
  const label = subject.label.trim().toLowerCase();
  const hay = `${label} ${(subject.franchise ?? '').toLowerCase()}`;
  return hay.includes(want) || want.includes(label);
}

export async function vetCompanion(
  imageB64: string,
  mediaType: CompanionMedia,
  expected: string,
  opts?: { runMode?: 'production' | 'test' },
): Promise<CompanionVerdict> {
  const plan = await composeSkin(imageB64, mediaType, { runMode: opts?.runMode });
  const safe = plan.safe === true;
  const matches = labelMatches(plan.subject, expected);
  return {
    ok: safe && matches,
    safe,
    matches,
    label: plan.subject.label,
    reason: !safe ? 'flagged not kid-safe' : !matches ? `looks like "${plan.subject.label}", not "${expected}"` : 'ok',
  };
}
