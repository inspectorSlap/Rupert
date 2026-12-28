import { zoneSaid } from '../utils/date';
import { settings } from '../profile/settings';
import { he } from '../profile/pronouns';
import {
  guessPlace,
  rankAtSpot,
  decideEscalation,
  type PlaceGuess,
  type EscalationAction,
  type EscalationDecision,
  type StopObservation,
} from './place-guess';
import { PLACE_CATEGORY_AFFINITY, type ConfirmedPlace, type PlaceCategory } from './place-corpus';
import { matchRoutine, type RoutinePlace } from './routine-places';
import { preferenceScore, type PreferenceTier } from './place-preferences';
import { deriveTemporalContext } from './place-confirm';
import type { GeoCandidate } from '../utils/geocoding';

export interface ResolvedCandidate {
  name:           string;
  distanceM:      number | null;
  prominenceRank: number;
  preferenceTier: PreferenceTier;
}

export interface CorpusMatch {
  name:           string;
  distanceM:      number;
  confirmedCount: number;
  category:       PlaceCategory;

  withinRadius:   boolean;

  atSpot?:        { name: string; distanceM: number; confirmed: number; atThisTime: number; rejected: number; rejectedAtThisTime: number }[];
}

export type IdentityConfidence = 'confident' | 'popularity_pick' | 'ambiguous';

export interface LocationGrounding {
  lat:                number;
  lng:                number;
  dwellMin:           number;
  accuracyM:          number | null;
  arrivedAtIso:       string;
  when:               string;
  candidates:         ResolvedCandidate[];
  nearestCandidate:   ResolvedCandidate | null;
  prominencePick:     ResolvedCandidate | null;
  corpusMatch:        CorpusMatch | null;
  guessedName:        string;
  confidence:         number;
  matched:            PlaceGuess['matched'];
  rationale:          string;
  identityConfidence: IdentityConfidence;

  temporalRoutine:    { label: string; windowLabel: string; distanceM: number } | null;
  escalation:         EscalationAction;
}

export function googleTypesToCategory(types: string[]): PlaceCategory {
  const t = new Set(types.map(x => x.toLowerCase()));
  if (t.has('cafe') || t.has('coffee_shop')) return 'coffee';
  if (t.has('supermarket') || t.has('grocery_or_supermarket') || t.has('grocery_store')) return 'grocery';
  if (t.has('restaurant') || t.has('bar') || t.has('meal_takeaway') || t.has('food')) return 'restaurant';
  if (t.has('hardware_store') || t.has('home_goods_store') || t.has('home_improvement_store')) return 'home_improvement';
  if (t.has('electronics_store')) return 'electronics';
  if (t.has('book_store')) return 'books';
  if (t.has('school') || t.has('primary_school') || t.has('secondary_school') || t.has('university') || t.has('preschool')) return 'school';
  if (t.has('hospital') || t.has('doctor') || t.has('dentist') || t.has('pharmacy') || t.has('physiotherapist')) return 'medical';
  if (t.has('park') || t.has('gym') || t.has('sports_complex') || t.has('stadium')) return 'recreation';
  return 'other';
}

function tierOf(score: number): PreferenceTier {
  return score > 0 ? 'like' : score < 0 ? 'avoid' : 'neutral';
}

function deriveIdentityConfidence(
  matched: PlaceGuess['matched'],
  corpusMatch: CorpusMatch | null,
  nearestCandidate: ResolvedCandidate | null,
  prominencePick: ResolvedCandidate | null,
): IdentityConfidence {
  if (matched === 'confirmed' && corpusMatch) {
    if (
      prominencePick &&
      prominencePick.name !== corpusMatch.name &&
      prominencePick.distanceM != null &&
      prominencePick.distanceM > corpusMatch.distanceM
    ) {
      return 'popularity_pick';
    }
    return 'confident';
  }
  if (corpusMatch && corpusMatch.name !== (nearestCandidate?.name ?? prominencePick?.name ?? '')) {
    return 'popularity_pick';
  }
  if (
    prominencePick &&
    nearestCandidate &&
    prominencePick.name !== nearestCandidate.name &&
    prominencePick.distanceM != null &&
    nearestCandidate.distanceM != null &&
    prominencePick.distanceM > nearestCandidate.distanceM
  ) {
    return 'popularity_pick';
  }
  return 'ambiguous';
}

export interface ResolvedStop {
  grounding: LocationGrounding;
  guess:     PlaceGuess;
  stopObs:   StopObservation;
  decision:  EscalationDecision;
}

export async function resolveStopGrounding(
  input: {
    lat:          number;
    lng:          number;
    accuracyM:    number | null;
    dwellMin:     number;
    arrivedAtIso: string;
    candidates:   GeoCandidate[];
  },
  corpus: ConfirmedPlace[],
  routines: RoutinePlace[] = [],
): Promise<ResolvedStop> {
  const candidateNames = input.candidates.map(c => c.name);
  const candidateCategories = input.candidates.map(c => googleTypesToCategory(c.types));
  const stopObs: StopObservation = {
    lat:                 input.lat,
    lng:                 input.lng,
    accuracyM:           input.accuracyM ?? undefined,
    dwellMin:            input.dwellMin,
    arrivedAtIso:        input.arrivedAtIso,
    candidates:          candidateNames,
    candidateCategories,
  };
  const guess = await guessPlace(stopObs, { confirmedPlaces: corpus, affinity: PLACE_CATEGORY_AFFINITY });
  const esc = decideEscalation(guess);

  const resolved: ResolvedCandidate[] = input.candidates.map(c => ({
    name:           c.name,
    distanceM:      c.distanceM,
    prominenceRank: c.prominenceRank,
    preferenceTier: tierOf(preferenceScore(`${c.name} ${c.types.join(' ')}`)),
  }));
  const withDist = resolved.filter(c => c.distanceM != null);
  const nearestCandidate = withDist.length
    ? withDist.reduce((a, b) => (a.distanceM! <= b.distanceM! ? a : b))
    : null;
  const prominencePick = resolved.find(c => c.prominenceRank === 0) ?? resolved[0] ?? null;

  let corpusMatch: CorpusMatch | null = null;
  const atSpot = rankAtSpot(corpus.map(p => ({ place: p, distanceM: guess.features.distancesM[p.id] }))
    .filter((x): x is { place: ConfirmedPlace; distanceM: number } => x.distanceM !== undefined && x.distanceM <= guess.matchRadiusM), input.arrivedAtIso);
  const nearest = guess.features.nearest;
  const leadId = guess.guessedPlaceId ?? nearest?.id;
  const cp = leadId ? corpus.find(p => p.id === leadId) : undefined;
  if (cp) {
    const d = guess.features.distancesM[cp.id] ?? nearest?.distanceM ?? 0;
    corpusMatch = {
      name:           cp.name,
      distanceM:      Math.round(d),
      confirmedCount: cp.confirmedCount ?? 1,
      category:       cp.category,
      withinRadius:   guess.matched === 'confirmed' && d <= guess.matchRadiusM,
      ...(atSpot.length ? { atSpot: atSpot.map(x => ({ name: x.place.name, distanceM: Math.round(x.distanceM), confirmed: x.visits, atThisTime: x.similarVisits, rejected: x.rejections, rejectedAtThisTime: x.similarRejections })) } : {}),
    };
  }

  const identityConfidence = deriveIdentityConfidence(
    guess.matched, corpusMatch, nearestCandidate, prominencePick,
  );

  const ctx = deriveTemporalContext(input.arrivedAtIso);
  const when = ctx.dayOfWeek ? `${ctx.dayOfWeek} ${ctx.dateLocal} ${ctx.timeLocal} ${zoneSaid(input.arrivedAtIso)}` : input.arrivedAtIso;

  const routineMatch = matchRoutine(
    { lat: input.lat, lng: input.lng, arrivedAtIso: input.arrivedAtIso },
    routines, corpus,
  );

  const grounding: LocationGrounding = {
    lat:              input.lat,
    lng:              input.lng,
    dwellMin:         input.dwellMin,
    accuracyM:        input.accuracyM,
    arrivedAtIso:     input.arrivedAtIso,
    when,
    candidates:       resolved,
    nearestCandidate,
    prominencePick,
    corpusMatch,
    guessedName:      guess.guessedName,
    confidence:       guess.confidence,
    matched:          guess.matched,
    rationale:        guess.rationale,
    identityConfidence,
    temporalRoutine:  null,
    escalation:       esc.action,
  };

  let decision = esc;
  if (routineMatch) {
    grounding.guessedName        = routineMatch.name;
    grounding.confidence         = Math.max(grounding.confidence, 0.9);
    grounding.matched            = 'confirmed';
    grounding.identityConfidence = 'confident';
    grounding.escalation         = 'assert';
    grounding.temporalRoutine    = { label: routineMatch.label, windowLabel: routineMatch.windowLabel, distanceM: routineMatch.distanceM };
    grounding.rationale =
      `Declared routine "${routineMatch.label}" (${routineMatch.windowLabel}) matched — stop ${routineMatch.distanceM} m ` +
      `from "${routineMatch.name}" (within radius). ` + grounding.rationale;
    decision = { action: 'assert', reason: `Declared routine "${routineMatch.label}" matched within ${routineMatch.distanceM} m — assert.` };
  }

  return { grounding, guess, stopObs, decision };
}

function dwellBucket(dwellMin: number): 'brief' | 'visit' {
  return dwellMin <= 15 ? 'brief' : 'visit';
}

export function formatLocationGroundingBlock(g: LocationGrounding): string {
  const lines: string[] = [];
  lines.push(
    `[LOCATION GROUNDING] — a stop closed; identify where ${settings.operatorName} actually was. The mechanical ` +
    `layer proposes a name from proximity + ${settings.operatorName}'s own confirmed-places corpus; YOU make the ` +
    'final call and may override it. Only surface an insight if the stop genuinely warrants one.',
  );
  lines.push(`- When: ${g.when} (context matters — weekday vs weekend, time of day)`);
  lines.push(
    `- Raw fix: ${g.lat.toFixed(5)}, ${g.lng.toFixed(5)} · dwell ${g.dwellMin} min` +
    (g.accuracyM != null ? ` · GPS accuracy ±${g.accuracyM} m` : ''),
  );
  if (g.temporalRoutine) {
    lines.push(
      `- DECLARED ROUTINE MATCH: this is ${settings.operatorName}'s OWN recurring place×time — "${g.temporalRoutine.label}" ` +
      `(${g.temporalRoutine.windowLabel}), stop ${g.temporalRoutine.distanceM} m from it. Name it "${g.guessedName}" ` +
      `unless the evidence strongly contradicts — a routine ${settings.operatorName} declared is a strong prior, not a cold guess ` +
      `(it resolves the place even when ${settings.subjectPronoun} parked in an unusual spot).`,
    );
  }
  lines.push(
    g.corpusMatch
      ? `- Nearest CONFIRMED place (${settings.operatorName}'s corpus): "${g.corpusMatch.name}" ${g.corpusMatch.distanceM} m away · ` +
        `${g.corpusMatch.category} · confirmed ${g.corpusMatch.confirmedCount}×` +
        (g.corpusMatch.withinRadius ? ' → strong match, inside the fix radius' : ' → nearby but outside the fix radius')
      : `- Nearest CONFIRMED place (${settings.operatorName}'s corpus): none within range (this stop is not yet in the corpus)`,
  );
  if (g.corpusMatch?.atSpot && g.corpusMatch.atSpot.length > 1) {
    lines.push(`- MORE THAN ONE known place at this spot (a shared building or plaza). ${settings.operatorName}'s own answers, at this time of week first: ` +
      g.corpusMatch.atSpot.map(x => `"${x.name}" confirmed ${x.confirmed}× (${x.atThisTime} at this time of week), not-this ${x.rejected}× (${x.rejectedAtThisTime} at this time)`).join('; ') +
      `. Name the one ${settings.possessivePronoun} answers support; never one ${he('has')} said this spot is not.`);
  }
  if (g.candidates.length) {
    lines.push('- Reverse-geocode candidates (Google prominence order):');
    for (const c of g.candidates.slice(0, 6)) {
      const dist = c.distanceM != null ? `${c.distanceM} m` : 'dist ?';
      const pref = c.preferenceTier !== 'neutral' ? ` · pref:${c.preferenceTier}` : '';
      lines.push(`    • ${c.name} · ${dist} · prominence #${c.prominenceRank}${pref}`);
    }
  } else {
    lines.push('- Reverse-geocode candidates: none returned');
  }
  lines.push(`- Mechanical guess: "${g.guessedName}" (confidence ${g.confidence.toFixed(2)}, matched=${g.matched})`);
  if (g.identityConfidence === 'popularity_pick' && g.prominencePick) {
    const nearer = g.corpusMatch
      ? `the nearer corpus-confirmed "${g.corpusMatch.name}" (${g.corpusMatch.distanceM} m)`
      : g.nearestCandidate
        ? `the nearer "${g.nearestCandidate.name}" (${g.nearestCandidate.distanceM} m)`
        : 'a nearer place';
    lines.push(
      `- CAUTION: the most-prominent Google pin ("${g.prominencePick.name}", ` +
      `${g.prominencePick.distanceM ?? '?'} m) is FARTHER than ${nearer}. Naming the prominent pin ` +
      `over the nearer place is a misidentification. Identify where ${settings.operatorName} was actually at; if it is ` +
      'genuinely ambiguous, say so rather than assert a confident name.',
    );
  } else if (g.identityConfidence === 'ambiguous') {
    lines.push(
      '- NOTE: several candidates with no clearly-nearest one and no corpus match — the identity is ' +
      'genuinely ambiguous. Prefer hedged language or omission over a confident name.',
    );
  }
  return lines.join('\n');
}

export function locationGroundingColumns(g: LocationGrounding): Record<string, string> {
  const bucket = dwellBucket(g.dwellMin);
  const out: Record<string, string> = {
    'grounding.location_place':            g.guessedName,
    'grounding.location_guess_confidence': g.confidence.toFixed(2),
    'grounding.location_matched':          g.matched,
    'grounding.location_dwell_min':        String(g.dwellMin),
    'grounding.location_dwell_bucket':     bucket,
    'cohort.location_dwell_bucket':        bucket,
    'grounding.location_when':             g.when,
    'grounding.location_candidate_count':  String(g.candidates.length),
    'grounding.location_identity_confidence': g.identityConfidence,
    'cohort.location_identity_confidence':    g.identityConfidence,
    'cohort.location_matched':                g.matched,
  };
  if (g.accuracyM != null) out['grounding.location_fix_accuracy_m'] = String(g.accuracyM);
  if (g.temporalRoutine) {
    out['grounding.location_temporal_routine'] =
      `${g.temporalRoutine.label} (${g.temporalRoutine.windowLabel}, ${g.temporalRoutine.distanceM}m)`;
  }
  if (g.corpusMatch) {
    out['grounding.location_corpus_match'] =
      `${g.corpusMatch.name} (${g.corpusMatch.distanceM}m, ${g.corpusMatch.confirmedCount}x, ${g.corpusMatch.category})` +
      (g.corpusMatch.atSpot && g.corpusMatch.atSpot.length > 1
        ? ` | at this spot: ${g.corpusMatch.atSpot.map(x => `${x.name} ${x.confirmed}x/${x.atThisTime} now, not ${x.rejected}x/${x.rejectedAtThisTime} now`).join('; ')}` : '');
  }
  if (g.nearestCandidate) {
    out['grounding.location_nearest_candidate'] =
      `${g.nearestCandidate.name}${g.nearestCandidate.distanceM != null ? ` (${g.nearestCandidate.distanceM}m)` : ''}`;
  }
  if (g.prominencePick) {
    out['grounding.location_prominence_pick'] =
      `${g.prominencePick.name}${g.prominencePick.distanceM != null ? ` (${g.prominencePick.distanceM}m)` : ''} #${g.prominencePick.prominenceRank}`;
  }
  const topAlt = g.nearestCandidate && g.nearestCandidate.name !== g.guessedName
    ? g.nearestCandidate
    : g.candidates.find(c => c.name !== g.guessedName) ?? null;
  if (topAlt) {
    out['grounding.location_top_alt'] =
      `${topAlt.name}${topAlt.distanceM != null ? ` (${topAlt.distanceM}m)` : ''}`;
  }
  return out;
}
