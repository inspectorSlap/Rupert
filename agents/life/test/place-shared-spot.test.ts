// Places that share a spot, such as a gym and a preschool in one building. The nearest name must not win every time: an
// answer lands on the business it names, and "not this" is remembered at the spot.
import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: { firestore: { Timestamp: { now: () => 'now' }, FieldValue: { increment: (n: number) => n } } } }));
import { planConfirmation, sameBusiness, withTime, MAX_EVIDENCE, type ConfirmedPlace } from '../src/location/place-corpus';
import { guessPlace, rankAtSpot, similarTime, type StopObservation } from '../src/location/place-guess';

const SPOT = { lat: 35.01, lng: -120.02 };
const place = (over: Partial<ConfirmedPlace>): ConfirmedPlace => ({ id: 'p', name: 'x', category: 'other', ...SPOT, aliases: [], confirmedCount: 1,
  lastConfirmedAt: 'now' as any, createdAt: 'now' as any, source: 'operator_confirmation', ...over });
// Tuesday and Thursday evenings, and a Monday morning, in November 2026 (ET).
const TUE_EVE = '2026-11-17T23:30:00.000Z', THU_EVE = '2026-11-19T23:35:00.000Z', THU_EVE_2 = '2026-11-12T23:40:00.000Z', MON_AM = '2026-11-16T13:00:00.000Z';
const NEXT_TUE_EVE = '2026-11-24T23:20:00.000Z';

describe('a confirmation lands on the business it names', () => {
  const preschool = place({ id: 'pre', name: 'Lakeview Preschool - Oakfield' });
  it('a different business at the same spot is its own place, never an alias; the guess he rejected is recorded against its place', () => {
    const plan = planConfirmation([preschool], { name: 'Oakfield Gym & Pool', ...SPOT, alias: 'Lakeview Preschool - Oakfield', rejected: ['Lakeview Preschool - Oakfield'] });
    expect(plan).toMatchObject({ target: null, rejectedIds: ['pre'], alias: null, unalias: null, notHere: [] });
  });
  it('an old merge heals: his answer that is an alias of the place whose name he rejects becomes its own place, the alias removed', () => {
    const merged = place({ id: 'hl', name: 'Lakeview Crafts', aliases: ['Corner Grill'] });
    expect(planConfirmation([merged], { name: 'Corner Grill', ...SPOT, rejected: ['Lakeview Crafts'] })).toMatchObject({ target: null, rejectedIds: ['hl'], alias: null, unalias: 'hl' });
  });
  it('the same business (its name or another spelling) reinforces it', () => {
    const gym = place({ id: 'gym', name: 'Oakfield Gym & Pool', aliases: ['Oakfield Gym'] });
    expect(planConfirmation([preschool, gym], { name: 'oakfield gym', ...SPOT }).target).toBe('gym');
    expect(sameBusiness(gym, 'OAKFIELD GYM & POOL')).toBe(true);
    expect(sameBusiness(gym, 'Lakeview Preschool - Oakfield')).toBe(false);
  });
  it('an alias is never another business at the spot, nor a name he rejected', () => {
    const gym = place({ id: 'gym', name: 'Oakfield Gym & Pool' });
    expect(planConfirmation([preschool, gym], { name: 'Oakfield Gym & Pool', ...SPOT, alias: 'Lakeview Preschool - Oakfield' }).alias).toBeNull();
    expect(planConfirmation([gym], { name: 'Oakfield Gym & Pool', ...SPOT, alias: 'Oakfield Gym Pool' }).alias).toBe('Oakfield Gym Pool');
  });
  it('keeps the newest evidence, once each', () => {
    expect(withTime(['a', 'b'], 'b')).toEqual(['a', 'b']);
    expect(withTime(Array.from({ length: MAX_EVIDENCE }, (_, i) => `t${String(i).padStart(3, '0')}`), 'z')).toHaveLength(MAX_EVIDENCE);
  });
});

describe('the guess weighs his answers at this time of week', () => {
  const preschool = place({ id: 'pre', name: 'Lakeview Preschool - Oakfield', visits: [MON_AM], rejections: [TUE_EVE, THU_EVE, THU_EVE_2] });
  const gym = place({ id: 'gym', name: 'Oakfield Gym & Pool', visits: [TUE_EVE, THU_EVE, THU_EVE_2] });
  const stop = (at: string): StopObservation => ({ ...SPOT, accuracyM: 20, dwellMin: 75, arrivedAtIso: at, candidates: ['Lakeview Preschool - Oakfield', 'Oakfield Gym & Pool'] });

  it('similar time means the same weekday within two hours', () => {
    expect(similarTime(TUE_EVE, NEXT_TUE_EVE)).toBe(true);
    expect(similarTime(TUE_EVE, THU_EVE)).toBe(false);
    expect(similarTime(MON_AM, NEXT_TUE_EVE)).toBe(false);
  });
  it('on a Tuesday night the gym leads; the preschool he keeps rejecting at this spot does not', async () => {
    const g = await guessPlace(stop(NEXT_TUE_EVE), { confirmedPlaces: [preschool, gym] });
    expect(g).toMatchObject({ guessedName: 'Oakfield Gym & Pool', guessedPlaceId: 'gym', matched: 'confirmed' });
    expect(g.alternatives.map(a => a.name)).not.toContain('Lakeview Preschool - Oakfield');   // rejected here, and not offered
    expect(rankAtSpot([{ place: preschool, distanceM: 0 }, { place: gym, distanceM: 0 }], NEXT_TUE_EVE)[0].place.id).toBe('gym');
  });
  it('two businesses he really visits at the spot: the lead fits the time, the other is offered, and it asks', async () => {
    const daycare = place({ id: 'pre', name: 'Lakeview Preschool - Oakfield', visits: ['2026-11-09T13:05:00.000Z', MON_AM] });
    const am = await guessPlace(stop('2026-11-23T13:10:00.000Z'), { confirmedPlaces: [daycare, gym] });   // a Monday morning
    expect(am.guessedName).toBe('Lakeview Preschool - Oakfield');
    expect(am.alternatives.map(a => a.name)).toContain('Oakfield Gym & Pool');
    expect(am.confidence).toBeLessThanOrEqual(0.55);   // a real rival here: ask, offering both
  });
  it('places from before times were kept still count their confirmations', () => {
    const old = place({ id: 'old', name: 'Lakeview Market', confirmedCount: 3 });
    expect(rankAtSpot([{ place: old, distanceM: 10 }], NEXT_TUE_EVE)[0]).toMatchObject({ score: 3, visits: 3 });
  });
});

describe('a spot remembers names he said it is not', () => {
  it('a rejected name that is no known place here stays on the spot, and is never offered there', async () => {
    const gym = place({ id: 'gym', name: 'Oakfield Gym & Pool', visits: [TUE_EVE], notHere: ['Lakeview Preschool - Oakfield'] });
    const plan = planConfirmation([gym], { name: 'Oakfield Gym & Pool', ...SPOT, rejected: ['Lakeview Playhouse'] });
    expect(plan).toMatchObject({ target: 'gym', notHere: ['Lakeview Playhouse'], notHereOn: 'gym' });
    const g = await guessPlace({ ...SPOT, accuracyM: 20, dwellMin: 60, arrivedAtIso: NEXT_TUE_EVE, candidates: ['Lakeview Preschool - Oakfield'] }, { confirmedPlaces: [gym] });
    expect(g.guessedName).toBe('Oakfield Gym & Pool');
    expect(g.alternatives.map(a => a.name)).not.toContain('Lakeview Preschool - Oakfield');
  });
  it('one business matches over a campus-wide radius; a different one at 150 m is its own place', () => {
    const school = place({ id: 'abs', name: 'Oakfield School' });
    const away = { lat: SPOT.lat + 0.0018, lng: SPOT.lng };   // about 200 m north
    expect(planConfirmation([school], { name: 'Oakfield School', ...away }).target).toBe('abs');
    expect(planConfirmation([school], { name: 'Hill Dental', ...away }).target).toBeNull();
  });
});
