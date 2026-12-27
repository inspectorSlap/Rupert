import { settings } from '../profile/settings';
export const PLACE_PREFERENCES_VERBATIM = settings.placePreferences;
export type PreferenceTier = 'like' | 'neutral' | 'avoid';
export const PREFERENCE_KEYWORDS = settings.placeKeywords;

export function preferenceScore(candidateText: string): number {
  const t = candidateText.toLowerCase();
  let score = 0;
  for (const k of PREFERENCE_KEYWORDS) {
    if (t.includes(k.pattern)) score += k.tier === 'like' ? 0.34 : k.tier === 'avoid' ? -0.34 : 0;
  }
  return Math.max(-1, Math.min(1, score));
}
