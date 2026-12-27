import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { admin, db } from '../firestore/admin';
import {
  recordRejectionsAt,
  reinforceConfirmedPlace,
  upsertConfirmedPlace,
  type PlaceCategory,
} from './place-corpus';
import type { PlaceGuess, StopObservation, EscalationDecision } from './place-guess';

import { COL } from '../firestore/collections';
import { recordConfirmedPlace, recordRejectedPlaces } from './stop-identity';

export const PLACE_IDENTITY_SURFACE = 'life.location-place-identity-v1';

const CONFIRM_TTL_MINUTES = 7 * 24 * 60;

export interface PlaceAnswer {
  correct:        boolean;

  actualName?:    string;
  actualCategory?: PlaceCategory;
}

export interface PendingPlaceConfirmationView {
  requestId:   string;
  status:      'pending' | 'answered' | 'expired';
  question:    string;
  guessedName: string;
  confidence:  number;
  choices:     ConfirmChoice[];
  when:        string | null;
  dwellMin:    number | null;
  createdAt:   string | null;
  expiresAt:   string | null;
}

async function bumpHealth(field: 'asked' | 'asserted' | 'held'): Promise<void> {
  await db.collection(COL.rupertHealth).doc('placeConfirmations').set(
    {
      [`${field}Total`]: admin.firestore.FieldValue.increment(1),
      lastActionAt:      admin.firestore.Timestamp.now(),
      ...(field === 'asked' ? { lastEscalationAt: admin.firestore.Timestamp.now() } : {}),
    },
    { merge: true },
  );
}

export interface ConfirmChoice {
  id:        string;
  label:     string;
  placeId?:  string;
  category?: PlaceCategory;
  kind:      'guess' | 'alt' | 'elsewhere';
}

export const MAX_PLACE_CHOICES = 5;

export const CHOICE_RADIUS_M = 60;

export function buildConfirmChoices(
  guess: PlaceGuess,
  stop?: { candidates?: ({ name: string; distanceM: number | null } | string)[]; accuracyM?: number | null },
  lead?: string | null,
): ConfirmChoice[] {
  const out: ConfirmChoice[] = [];
  const has = (label: string) => out.some(c => c.label.toLowerCase() === label.toLowerCase());
  const leadName = lead && lead !== 'unknown' ? lead : (guess.guessedName && guess.guessedName !== 'unknown' ? guess.guessedName : null);
  if (leadName) {
    const fromGuess = leadName.toLowerCase() === (guess.guessedName ?? '').toLowerCase();
    out.push({ id: 'guess', label: leadName, ...(fromGuess ? { placeId: guess.guessedPlaceId, category: guess.category } : {}), kind: 'guess' });
  }
  const radius = Math.max(CHOICE_RADIUS_M, 2 * (stop?.accuracyM ?? 0));
  const nearby = (stop?.candidates ?? [])
    .map(c => (typeof c === 'string' ? { name: c, distanceM: null } : c))
    .filter(c => c?.name && (c.distanceM == null || c.distanceM <= radius))
    .sort((a, b) => (a.distanceM ?? 1e9) - (b.distanceM ?? 1e9));
  const extras = [
    ...nearby.map(c => ({ name: c.name, placeId: undefined as string | undefined })),
    ...(guess.alternatives ?? []).map(a => ({ name: a.name, placeId: a.placeId })),
  ];
  if (leadName && guess.guessedName && guess.guessedName !== 'unknown') extras.unshift({ name: guess.guessedName, placeId: guess.guessedPlaceId });
  for (const e of extras) {
    if (out.length >= MAX_PLACE_CHOICES) break;
    if (!e.name || has(e.name)) continue;
    out.push({ id: `alt-${out.length}`, label: e.name, placeId: e.placeId, kind: 'alt' });
  }
  out.push({ id: 'elsewhere', label: 'Somewhere else', kind: 'elsewhere' });
  return out;
}

export async function openPlaceConfirmation(
  stop: StopObservation,
  guess: PlaceGuess,
  decision: EscalationDecision,
  stopId?: string,

  nearby?: { name: string; distanceM: number | null }[],
): Promise<{ action: EscalationDecision['action']; requestId?: string }> {
  if (decision.action === 'assert') {
    await bumpHealth('asserted');
    logger.info('openPlaceConfirmation: asserted (no question, no corpus change)', {
      place: guess.guessedName, confidence: guess.confidence, placeId: guess.guessedPlaceId,
    });
    return { action: 'assert' };
  }

  if (decision.action === 'hold') {
    await bumpHealth('held');
    logger.info('openPlaceConfirmation: held', { place: guess.guessedName, confidence: guess.confidence });
    return { action: 'hold' };
  }

  const ref = db.collection(COL.pendingPlaceConfirmations).doc();
  const question = `Were you at ${guess.guessedName}?`;
  await ref.set({
    requestId:   ref.id,
    status:      'pending',
    deferred:    true,
    askWhenHome: true,
    deliveredAt: null,
    question,
    choices:     buildConfirmChoices(guess, { candidates: nearby ?? stop.candidates, accuracyM: stop.accuracyM }),
    nearby:      nearby ?? null,
    stopId:      stopId ?? null,
    stop:        sanitizeStop(stop),
    guess:       sanitizeGuess(guess),
    createdAt:   admin.firestore.Timestamp.now(),
    expiresAt:   admin.firestore.Timestamp.fromDate(new Date(Date.now() + CONFIRM_TTL_MINUTES * 60_000)),
  });
  await bumpHealth('asked');
  logger.info('openPlaceConfirmation: queued (deferred, ask-when-home)', { requestId: ref.id, place: guess.guessedName, confidence: guess.confidence });
  return { action: 'ask_later', requestId: ref.id };
}

export async function answerPlaceConfirmation(
  requestId: string,
  answer: PlaceAnswer,
): Promise<{ ok: boolean; error?: string; placeId?: string; lessonId?: string }> {
  const ref = db.collection(COL.pendingPlaceConfirmations).doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) return { ok: false, error: 'unknown requestId' };

  const doc = snap.data() as any;
  if (doc.status !== 'pending') return { ok: false, error: `already ${doc.status}` };

  const stop = doc.stop as ReturnType<typeof sanitizeStop>;
  const guess = doc.guess as ReturnType<typeof sanitizeGuess>;

  let placeId: string | undefined;
  let kind: 'guess-confirmed' | 'guess-corrected';

  if (answer.correct) {
    kind = 'guess-confirmed';
    if (guess.guessedPlaceId) {
      await reinforceConfirmedPlace(guess.guessedPlaceId, stop.arrivedAtIso);
      placeId = guess.guessedPlaceId;
    } else {
      placeId = await upsertConfirmedPlace({
        name:     answer.actualName ?? guess.guessedName,
        category: answer.actualCategory ?? guess.category ?? 'other',
        lat:      stop.lat,
        lng:      stop.lng,
        alias:    guess.guessedName,
        at:       stop.arrivedAtIso,
      });
    }
  } else {
    kind = 'guess-corrected';
    if (answer.actualName) {
      placeId = await upsertConfirmedPlace({
        name:     answer.actualName,
        category: answer.actualCategory ?? 'other',
        lat:      stop.lat,
        lng:      stop.lng,
        rejected: [guess.guessedName],
        at:       stop.arrivedAtIso,
      });
    } else if (guess.guessedName && guess.guessedName !== 'unknown') {
      await recordRejectionsAt({ lat: stop.lat, lng: stop.lng, names: [guess.guessedName], at: stop.arrivedAtIso });
    }
  }

  const lessonId = await writePlaceLesson({ kind, stop, guess, answer, placeId });

  if (doc.stopId) {
    const leadLabel: string | undefined = (doc.choices ?? []).find((c: any) => c.kind === 'guess')?.label ?? guess.guessedName;
    const placeLabels: string[] = (doc.choices ?? []).filter((c: any) => c.kind !== 'elsewhere').map((c: any) => String(c.label));
    const confirmedName = answer.correct ? (answer.actualName ?? leadLabel) : answer.actualName;
    if (confirmedName) {
      await recordConfirmedPlace(doc.stopId, confirmedName, 'question', requestId,
        placeLabels.filter(l => l.toLowerCase() !== confirmedName.toLowerCase()));
    } else {
      await recordRejectedPlaces(doc.stopId, placeLabels);
    }
  }

  await ref.set(
    {
      status:     'answered',
      answeredAt: admin.firestore.Timestamp.now(),
      answer,
      resolvedPlaceId: placeId ?? null,
      lessonId,
    },
    { merge: true },
  );

  logger.info('answerPlaceConfirmation: resolved', { requestId, correct: answer.correct, placeId, lessonId });
  return { ok: true, placeId, lessonId };
}

async function writePlaceLesson(params: {
  kind:   'guess-confirmed' | 'guess-corrected';
  stop:   ReturnType<typeof sanitizeStop>;
  guess:  ReturnType<typeof sanitizeGuess>;
  answer: PlaceAnswer;
  placeId?: string;
}): Promise<string> {
  const { kind, stop, guess, answer, placeId } = params;

  const c = stop.context;
  const when = c?.dateLocal ? `On ${c.dayOfWeek} ${c.dateLocal} at ${c.timeLocal} ${c.tz}` : `At ${stop.arrivedAtIso}`;
  const where = `(${stop.lat.toFixed(5)}, ${stop.lng.toFixed(5)})`;
  const lessonText =
    kind === 'guess-confirmed'
      ? `${when}, at ${where} [dwell ${stop.dwellMin} min], the guess "${guess.guessedName}" ` +
        `(confidence ${guess.confidence.toFixed(2)}, matched ${guess.matched}) was CORRECT. Reinforce this place at these coordinates; ` +
        `the day/time context is part of the pattern.`
      : `${when}, at ${where} [dwell ${stop.dwellMin} min], the guess "${guess.guessedName}" ` +
        `(confidence ${guess.confidence.toFixed(2)}, matched ${guess.matched}) was WRONG` +
        (answer.actualName ? `; the real place is "${answer.actualName}". Prefer it at these coordinates in this day/time context and treat "${guess.guessedName}" as a mislead.` : `.`);

  const ref = db.collection(COL.placeLessons).doc();
  await ref.set({
    id:        ref.id,
    createdAt: admin.firestore.Timestamp.now(),
    kind,
    surfaceId: PLACE_IDENTITY_SURFACE,
    stop,
    guess,
    answer,
    resolvedPlaceId: placeId ?? null,
    lessonText,
    published: false,
    lensPayload: {
      surfaceId:   PLACE_IDENTITY_SURFACE,
      scope:       'place-identity',
      trigger:     kind,
      lessonText,
      groundTruth: settings.confirmationSource,
      evidence: {
        coords:      { lat: stop.lat, lng: stop.lng },
        when:        stop.context,
        dwellMin:    stop.dwellMin,
        candidates:  stop.candidates,
        guessedName: guess.guessedName,
        confidence:  guess.confidence,
        matched:     guess.matched,
        correct:     answer.correct,
        actualName:  answer.actualName ?? null,
      },
    },
  });
  return ref.id;
}

export async function getPendingPlaceConfirmations(limit = 10): Promise<PendingPlaceConfirmationView[]> {
  const snap = await db.collection(COL.pendingPlaceConfirmations)
    .where('status', '==', 'pending')
    .limit(100)
    .get();
  const rows = snap.docs.map(d => {
    const x = d.data() as any;
    const ctx = x.stop?.context;
    const when = ctx?.dayOfWeek ? `${ctx.dayOfWeek} ${ctx.timeLocal ?? ''} ${ctx.tz ?? settings.timeZoneLabel}`.trim() : null;
    const choices = (Array.isArray(x.choices) && x.choices.length)
      ? x.choices
      : (x.guess ? buildConfirmChoices(x.guess as PlaceGuess, { candidates: x.nearby ?? x.stop?.candidates, accuracyM: x.stop?.accuracyM }) : []);
    const expiresMs = (x.expiresAt as admin.firestore.Timestamp | undefined)?.toMillis?.() ?? null;
    return {
      requestId:   d.id,
      status:      x.status as 'pending' | 'answered' | 'expired',
      question:    x.question ?? '',
      guessedName: x.guess?.guessedName ?? '',
      confidence:  x.guess?.confidence ?? 0,
      choices,
      when,
      dwellMin:    typeof x.stop?.dwellMin === 'number' ? x.stop.dwellMin : null,
      createdAt:   (x.createdAt as admin.firestore.Timestamp | undefined)?.toDate()?.toISOString() ?? null,
      expiresAt:   expiresMs ? new Date(expiresMs).toISOString() : null,
      _expiresMs:  expiresMs,
    };
  })
  .filter(r => r._expiresMs == null || r._expiresMs >= Date.now());
  rows.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return rows.slice(0, limit).map(({ _expiresMs, ...r }) => r);
}

const LESSON_TZ = settings.static.timezone;

export function deriveTemporalContext(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) {
    return { tz: LESSON_TZ, dateLocal: null, dayOfWeek: null, timeLocal: null, hourLocal: null, isWeekend: null };
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LESSON_TZ, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  const dayOfWeek = get('weekday');
  let hour = get('hour');
  if (hour === '24') hour = '00';
  return {
    tz:        LESSON_TZ,
    dateLocal: `${get('year')}-${get('month')}-${get('day')}`,
    dayOfWeek,
    timeLocal: `${hour}:${get('minute')}`,
    hourLocal: parseInt(hour, 10),
    isWeekend: dayOfWeek === 'Saturday' || dayOfWeek === 'Sunday',
  };
}

function sanitizeStop(stop: StopObservation) {
  return {
    lat:          stop.lat,
    lng:          stop.lng,
    accuracyM:    stop.accuracyM ?? null,
    dwellMin:     stop.dwellMin,
    arrivedAtIso: stop.arrivedAtIso,
    candidates:   stop.candidates ?? [],
    context:      deriveTemporalContext(stop.arrivedAtIso),
  };
}

function sanitizeGuess(guess: PlaceGuess) {
  return {
    guessedName:    guess.guessedName,
    guessedPlaceId: guess.guessedPlaceId ?? null,
    category:       guess.category ?? null,
    confidence:     guess.confidence,
    matched:        guess.matched,
    matchRadiusM:   guess.matchRadiusM,
    rationale:      guess.rationale,
    alternatives:   guess.alternatives,
  };
}

export async function leadPendingQuestionWith(stopId: string, likelyName: string): Promise<boolean> {
  const snap = await db.collection(COL.pendingPlaceConfirmations).where('stopId', '==', stopId).limit(5).get();
  const doc = snap.docs.find(d => d.get('status') === 'pending');
  if (!doc) return false;
  const x = doc.data() as any;
  await doc.ref.set({
    question: `Were you at ${likelyName}?`,
    choices:  buildConfirmChoices(x.guess as PlaceGuess, { candidates: x.nearby ?? x.stop?.candidates, accuracyM: x.stop?.accuracyM }, likelyName),
    leadSource: 'producer',
  }, { merge: true });
  return true;
}

export async function confirmPlaceForStop(stopId: string, name: string, rejected: string[] = [], coords?: { lat: number; lng: number; mechanicalName?: string | null; at?: string | null }, source: 'chat' | 'pwa' = 'chat'): Promise<{ ok: boolean; answeredRequestId: string | null }> {
  const snap = await db.collection(COL.pendingPlaceConfirmations).where('stopId', '==', stopId).limit(5).get();
  const pending = snap.docs.find(d => d.get('status') === 'pending');
  if (pending) {
    const r = await answerPlaceConfirmation(pending.id, { correct: false, actualName: name });
    if (rejected.length) {
      await recordRejectedPlaces(stopId, rejected);
      if (coords?.at) await recordRejectionsAt({ lat: coords.lat, lng: coords.lng, names: rejected, at: coords.at });
    }
    return { ok: r.ok, answeredRequestId: pending.id };
  }
  await recordConfirmedPlace(stopId, name, source, null, rejected);
  if (coords) await upsertConfirmedPlace({ name, category: 'other', lat: coords.lat, lng: coords.lng, rejected, ...(coords.at ? { at: coords.at } : {}) });
  return { ok: true, answeredRequestId: null };
}

export async function answerStopFromPwa(
  stopId: string,
  a: { confirm?: string | null; name?: string | null; notAt?: string[] },
  coords: { lat: number; lng: number; mechanicalName?: string | null; at?: string | null },
): Promise<{ ok: boolean; answeredRequestId: string | null }> {
  const snap = await db.collection(COL.pendingPlaceConfirmations).where('stopId', '==', stopId).limit(5).get();
  const pending = snap.docs.find(d => d.get('status') === 'pending');
  const shown = String(a.confirm ?? '').trim();
  if (shown) {
    if (pending) {
      const x = pending.data() as any;
      const lead = String((x.choices ?? []).find((c: any) => c.kind === 'guess')?.label ?? x.guess?.guessedName ?? '');
      const same = lead.toLowerCase() === shown.toLowerCase();
      const r = await answerPlaceConfirmation(pending.id, same ? { correct: true } : { correct: false, actualName: shown });
      return { ok: r.ok, answeredRequestId: pending.id };
    }
    await recordConfirmedPlace(stopId, shown, 'pwa');
    await upsertConfirmedPlace({ name: shown, category: 'other', lat: coords.lat, lng: coords.lng, ...(coords.at ? { at: coords.at } : {}) });
    return { ok: true, answeredRequestId: null };
  }
  const notAt = (a.notAt ?? []).map(n => String(n).trim()).filter(Boolean);
  const name = String(a.name ?? '').trim();
  if (name) return confirmPlaceForStop(stopId, name, notAt, coords, 'pwa');
  await recordRejectedPlaces(stopId, notAt);
  if (coords.at && notAt.length) await recordRejectionsAt({ lat: coords.lat, lng: coords.lng, names: notAt, at: coords.at });
  return { ok: true, answeredRequestId: null };
}
