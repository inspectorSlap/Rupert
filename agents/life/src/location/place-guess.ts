import { settings } from '../profile/settings';
import { localGeoFeatures, type GeoFeatures, type GeoFeaturesInput } from '../utils/geo';
import type { ConfirmedPlace, PlaceCategory } from './place-corpus';

export interface StopObservation {
  lat:                number;
  lng:                number;

  accuracyM?:         number;
  dwellMin:           number;
  arrivedAtIso:       string;

  candidates:         string[];

  candidateCategories?: PlaceCategory[];
}

export type GeoFn = (input: GeoFeaturesInput) => Promise<GeoFeatures> | GeoFeatures;

export interface GuessAlternative {
  name:       string;
  placeId?:   string;
  distanceM?: number;
  reason:     string;
}

export interface PlaceGuess {
  guessedName:    string;

  guessedPlaceId?: string;
  category?:      PlaceCategory;
  confidence:     number;
  dwellMin:       number;
  matched:        'confirmed' | 'candidate' | 'none';
  matchRadiusM:   number;
  rationale:      string;
  alternatives:   GuessAlternative[];
  features:       GeoFeatures;
}

export interface GuessContext {
  confirmedPlaces: ConfirmedPlace[];

  affinity?:       Partial<Record<PlaceCategory, number>>;

  geo?:            GeoFn;
}

export interface SpotPlace { place: ConfirmedPlace; distanceM: number; score: number; visits: number; similarVisits: number; rejections: number; similarRejections: number }

const ET = settings.static.timezone;

function weekHour(iso: string): { day: string; hour: number } | null {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: ET });
  const hour = Number(d.toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: ET })) % 24;
  return { day, hour };
}

export function similarTime(a: string, b: string): boolean {
  const x = weekHour(a), y = weekHour(b);
  return !!x && !!y && x.day === y.day && Math.min(Math.abs(x.hour - y.hour), 24 - Math.abs(x.hour - y.hour)) <= 2;
}

export function rankAtSpot(places: { place: ConfirmedPlace; distanceM: number }[], arrivedAtIso: string): SpotPlace[] {
  return places.map(({ place, distanceM }) => {
    const visits = place.visits ?? [], rejections = place.rejections ?? [];
    const sv = visits.filter(t => similarTime(t, arrivedAtIso)).length, sr = rejections.filter(t => similarTime(t, arrivedAtIso)).length;
    const pos = visits.length ? visits.length + sv : (place.confirmedCount ?? 1);
    const score = pos - 1.5 * (rejections.length + sr);
    return { place, distanceM, score, visits: visits.length || (place.confirmedCount ?? 0), similarVisits: sv, rejections: rejections.length, similarRejections: sr };
  }).sort((a, b) => b.score - a.score || a.distanceM - b.distanceM);
}

function withoutRejected(stop: StopObservation, rejected: Set<string>): StopObservation {
  const keep = stop.candidates.map((n, i) => (rejected.has(n.trim().toLowerCase()) ? -1 : i)).filter(i => i >= 0);
  return { ...stop, candidates: keep.map(i => stop.candidates[i]),
    ...(stop.candidateCategories ? { candidateCategories: keep.map(i => stop.candidateCategories![i]) } : {}) };
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function pickCandidate(
  stop: StopObservation,
  affinity?: Partial<Record<PlaceCategory, number>>,
): { name: string; category?: PlaceCategory } | null {
  if (stop.candidates.length === 0) return null;
  if (affinity && stop.candidateCategories && stop.candidateCategories.length === stop.candidates.length) {
    let bestIdx = 0;
    let bestScore = -1;
    stop.candidates.forEach((_, i) => {
      const cat = stop.candidateCategories![i];
      const score = affinity[cat] ?? 0;
      if (score > bestScore) { bestScore = score; bestIdx = i; }
    });
    return { name: stop.candidates[bestIdx], category: stop.candidateCategories[bestIdx] };
  }
  return { name: stop.candidates[0], category: stop.candidateCategories?.[0] };
}

export async function guessPlace(stop: StopObservation, ctx: GuessContext): Promise<PlaceGuess> {
  const geo = ctx.geo ?? localGeoFeatures;
  const places = ctx.confirmedPlaces.map(p => ({ id: p.id, lat: p.lat, lng: p.lng }));
  const features = await geo({ stop: { lat: stop.lat, lng: stop.lng }, places });

  const matchRadiusM = Math.round((stop.accuracyM ?? 50) + 75);
  const nearest = features.nearest;
  const nearestPlace = nearest ? ctx.confirmedPlaces.find(p => p.id === nearest.id) : undefined;

  const alternatives: GuessAlternative[] = [];

  const atSpot = rankAtSpot(ctx.confirmedPlaces
    .map(p => ({ place: p, distanceM: features.distancesM[p.id] }))
    .filter((x): x is { place: ConfirmedPlace; distanceM: number } => x.distanceM !== undefined && x.distanceM <= matchRadiusM), stop.arrivedAtIso);
  const rejectedHere = new Set([
    ...atSpot.filter(x => x.score <= 0).flatMap(x => [x.place.name, ...(x.place.aliases ?? [])]),
    ...atSpot.flatMap(x => x.place.notHere ?? []),
  ].map(n => n.trim().toLowerCase()));
  const lead = atSpot[0] && atSpot[0].score > 0 ? atSpot[0] : null;

  if (lead) {
    const leadPlace = lead.place;
    const proximity = 1 - lead.distanceM / matchRadiusM;
    const history = Math.min(0.12, Math.max(0, lead.score) * 0.03);
    let confidence = 0.7 + 0.18 * proximity + history;
    if (stop.dwellMin < 3) confidence = Math.min(confidence, 0.55);
    const rival = atSpot.slice(1).find(x => x.score > 0 && x.score >= lead.score * 0.5);
    if (rival) confidence = Math.min(confidence, 0.55);
    confidence = clamp01(confidence);

    for (const x of atSpot.slice(1)) {
      if (x.score > 0) alternatives.push({ name: x.place.name, placeId: x.place.id, distanceM: x.distanceM, reason: 'another place at this spot' });
    }
    for (const p of ctx.confirmedPlaces) {
      const d = features.distancesM[p.id];
      if (d !== undefined && d > matchRadiusM && d <= matchRadiusM * 2) {
        alternatives.push({ name: p.name, placeId: p.id, distanceM: d, reason: 'other confirmed place nearby' });
      }
    }
    const cand = pickCandidate(withoutRejected(stop, rejectedHere), ctx.affinity);
    if (cand && cand.name !== leadPlace.name && !alternatives.some(a => a.name === cand.name)) {
      alternatives.push({ name: cand.name, reason: 'top reverse-geocode candidate' });
    }
    const ev = `${lead.visits}× confirmed${lead.similarVisits ? `, ${lead.similarVisits} at this time of week` : ''}${lead.rejections ? `, ${lead.rejections}× not` : ''}`;

    return {
      guessedName:    leadPlace.name,
      guessedPlaceId: leadPlace.id,
      category:       leadPlace.category,
      confidence,
      matched:        'confirmed',
      dwellMin:       stop.dwellMin,
      matchRadiusM,
      rationale:      `Within ${Math.round(lead.distanceM)} m of confirmed "${leadPlace.name}" (${ev}) ` +
                      `(fix accuracy ${stop.accuracyM ?? '?'} m, match radius ${matchRadiusM} m, dwell ${stop.dwellMin} min)` +
                      (atSpot.length > 1 ? `; ${atSpot.length - 1} other known place(s) at this spot${rival ? `, "${rival.place.name}" close behind` : ''}.` : '.'),
      alternatives:   alternatives.slice(0, 4),
      features,
    };
  }

  const cand = pickCandidate(withoutRejected(stop, rejectedHere), ctx.affinity);
  if (nearestPlace && nearest && nearest.distanceM <= matchRadiusM * 2) {
    alternatives.push({ name: nearestPlace.name, placeId: nearestPlace.id, distanceM: nearest.distanceM, reason: 'nearest confirmed place (outside match radius)' });
  }
  if (cand) {
    let confidence = 0.35;
    if (stop.candidates.length > 1) confidence = 0.30;
    if (stop.dwellMin < 3) confidence = Math.min(confidence, 0.25);
    return {
      guessedName:  cand.name,
      category:     cand.category,
      confidence:   clamp01(confidence),
      matched:      'candidate',
      dwellMin:     stop.dwellMin,
      matchRadiusM,
      rationale:    `No confirmed place within ${matchRadiusM} m` +
                    (nearest ? ` (nearest confirmed is ${Math.round(nearest.distanceM)} m away)` : '') +
                    `; best reverse-geocode candidate, unconfirmed.`,
      alternatives: alternatives.slice(0, 3),
      features,
    };
  }

  return {
    guessedName:  'unknown',
    confidence:   0.10,
    matched:      'none',
    dwellMin:     stop.dwellMin,
    matchRadiusM,
    rationale:    'No confirmed place nearby and no reverse-geocode candidates.',
    alternatives: alternatives.slice(0, 3),
    features,
  };
}

export type EscalationAction = 'assert' | 'ask_later' | 'hold';

export interface EscalationDecision {
  action: EscalationAction;
  reason: string;
}

export const ESCALATION_THRESHOLDS = { assert: 0.85 } as const;

export const MIN_MEANINGFUL_DWELL_MIN = 5;

export function decideEscalation(guess: PlaceGuess): EscalationDecision {
  if (guess.dwellMin < MIN_MEANINGFUL_DWELL_MIN) {
    return { action: 'hold', reason: `Dwell ${guess.dwellMin} min < ${MIN_MEANINGFUL_DWELL_MIN} min — a brief hang, not a visit; hold.` };
  }
  if (guess.matched === 'confirmed' && guess.confidence >= ESCALATION_THRESHOLDS.assert) {
    return { action: 'assert', reason: `Strong confirmed match (${guess.confidence.toFixed(2)} ≥ ${ESCALATION_THRESHOLDS.assert}) — accept silently.` };
  }
  if (guess.guessedName !== 'unknown') {
    return { action: 'ask_later', reason: `Meaningful stay (${guess.dwellMin} min) we're unsure of (${guess.confidence.toFixed(2)}) — queue "were you at ${guess.guessedName}?" for the next at-home batch.` };
  }
  return { action: 'hold', reason: `No nameable place (confidence ${guess.confidence.toFixed(2)}) — hold.` };
}
