import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { admin } from '../src/firestore/admin';
import { matchRoutine, etDayAndMinutes, type RoutinePlace } from '../src/location/routine-places';
import { resolveStopGrounding } from '../src/location/place-resolve';
import type { ConfirmedPlace } from '../src/location/place-corpus';
import type { GeoCandidate } from '../src/utils/geocoding';

const T = admin.firestore.Timestamp.now();
const DEMO: ConfirmedPlace = {
  id: 'demo', name: 'Demo School', category: 'school', lat: 35.0, lng: -120.0,
  aliases: [], confirmedCount: 0, lastConfirmedAt: T, createdAt: T, source: 'operator_confirmation',
};
const STOP = { lat: 35.001682, lng: -120.0 };
const WED_3PM = '2026-09-16T19:08:04.377Z';
const demoRoutine = (over: Partial<RoutinePlace> = {}): RoutinePlace => ({
  id: 'r-demo', placeId: 'demo', label: 'Demo School pickup',
  days: [1, 2, 3, 4, 5], startMin: 14 * 60 + 45, endMin: 15 * 60 + 45, radiusM: 500, enabled: true, ...over,
});

describe('etDayAndMinutes — ET day/time extraction', () => {
  it('maps a Wednesday 15:08 ET instant to day 3, 908 min', () => {
    expect(etDayAndMinutes(WED_3PM)).toEqual({ day: 3, minutes: 15 * 60 + 8 });
  });
});

describe('matchRoutine — declared prior', () => {
  it('matches right day + inside window + within radius → returns the place (187 m)', () => {
    const m = matchRoutine({ ...STOP, arrivedAtIso: WED_3PM }, [demoRoutine()], [DEMO]);
    expect(m?.name).toBe('Demo School');
    expect(m?.distanceM).toBe(187);
  });
  it('wrong day (Sunday) → null', () => {
    expect(matchRoutine({ ...STOP, arrivedAtIso: '2026-09-13T19:08:04Z' }, [demoRoutine()], [DEMO])).toBeNull();
  });
  it('outside the time window (10am) → null', () => {
    expect(matchRoutine({ ...STOP, arrivedAtIso: '2026-09-16T14:00:00Z' }, [demoRoutine()], [DEMO])).toBeNull();
  });
  it('outside the proximity radius → null', () => {
    expect(matchRoutine({ ...STOP, arrivedAtIso: WED_3PM }, [demoRoutine({ radiusM: 100 })], [DEMO])).toBeNull();
  });
  it('disabled routine → null', () => {
    expect(matchRoutine({ ...STOP, arrivedAtIso: WED_3PM }, [demoRoutine({ enabled: false })], [DEMO])).toBeNull();
  });
});

describe('resolveStopGrounding — routine override + identityConfidence fix', () => {
  const candidates: GeoCandidate[] = [
    { name: 'River Example, PHD', types: ['doctor'], distanceM: 83, prominenceRank: 0 },
  ];
  const input = { ...STOP, accuracyM: 19.6, dwellMin: 6, arrivedAtIso: WED_3PM, candidates };

  it('NO routine: an unconfirmed pin with a known school 187 m away is popularity_pick, NOT confident', async () => {
    const { grounding } = await resolveStopGrounding(input, [DEMO], []);
    expect(grounding.guessedName).toBe('River Example, PHD');
    expect(grounding.identityConfidence).toBe('popularity_pick');
  });

  it('WITH the DEMO routine: resolves to "Demo School", confident, asserts', async () => {
    const { grounding } = await resolveStopGrounding(input, [DEMO], [demoRoutine()]);
    expect(grounding.guessedName).toBe('Demo School');
    expect(grounding.matched).toBe('confirmed');
    expect(grounding.identityConfidence).toBe('confident');
    expect(grounding.escalation).toBe('assert');
    expect(grounding.temporalRoutine?.distanceM).toBe(187);
  });
});
