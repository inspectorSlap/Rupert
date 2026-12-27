import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { haversineMeters, localGeoFeatures } from '../src/utils/geo';

const EARTH_RADIUS_M = 6_371_000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function expectedHaversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

describe('haversineMeters', () => {
  it('is 0 for a point against itself', () => {
    expect(haversineMeters(37.7749, -122.4194, 37.7749, -122.4194)).toBe(0);
  });

  it('is symmetric', () => {
    const a = { lat: 51.5074, lng: -0.1278 };
    const b = { lat: 40.7128, lng: -74.006 };
    expect(haversineMeters(a.lat, a.lng, b.lat, b.lng)).toBeCloseTo(
      haversineMeters(b.lat, b.lng, a.lat, a.lng),
      9,
    );
  });

  it('one degree of latitude at the equator is ~111194.9 m, within 0.5 m', () => {
    const d = haversineMeters(0, 0, 1, 0);
    expect(Math.abs(d - 111194.9)).toBeLessThanOrEqual(0.5);
  });

  it('one degree of longitude at 60N is about half the equatorial latitude degree, within 1%', () => {
    const latDegEquator = haversineMeters(0, 0, 1, 0);
    const lngDeg60N = haversineMeters(60, 0, 60, 1);
    const expected = latDegEquator / 2;
    const tolerance = expected * 0.01;
    expect(Math.abs(lngDeg60N - expected)).toBeLessThanOrEqual(tolerance);
  });
});

describe('localGeoFeatures', () => {
  const stop = { lat: 37.7749, lng: -122.4194 };

  it('with stop only (no places, no trail) returns nearest null, distancesM {} and trail null', () => {
    const result = localGeoFeatures({ stop });
    expect(result.nearest).toBeNull();
    expect(result.distancesM).toEqual({});
    expect(result.trail).toBeNull();
  });

  it('with stop + places returns distancesM rounded to 0.1 m and nearest is the closest place', () => {
    const places = [
      { id: 'home', lat: 37.776, lng: -122.42 },
      { id: 'work', lat: 37.79, lng: -122.4 },
      { id: 'gym', lat: 37.8, lng: -122.41 },
    ];
    const result = localGeoFeatures({ stop, places });

    const expectedDistances: Record<string, number> = {};
    for (const p of places) {
      expectedDistances[p.id] = round1(expectedHaversine(stop.lat, stop.lng, p.lat, p.lng));
    }

    expect(result.distancesM).toEqual(expectedDistances);

    let closestId = places[0].id;
    let closestDist = expectedDistances[places[0].id];
    for (const p of places) {
      if (expectedDistances[p.id] < closestDist) {
        closestDist = expectedDistances[p.id];
        closestId = p.id;
      }
    }

    expect(result.nearest).not.toBeNull();
    expect(result.nearest?.id).toBe(closestId);
    expect(result.nearest?.distanceM).toBe(expectedDistances[closestId]);
    expect(result.nearest?.distanceM).toBe(result.distancesM[result.nearest!.id]);
  });

  it('with stop + no trail returns trail null', () => {
    const result = localGeoFeatures({ stop, trail: [] });
    expect(result.trail).toBeNull();
  });

  it('with a known 3-point trail returns correct count, centroid, pathLengthM, netDisplacementM, wanderRadiusM', () => {
    const trail = [
      { lat: 37.77, lng: -122.42, tMs: 1_700_000_000_000 },
      { lat: 37.771, lng: -122.419 },
      { lat: 37.773, lng: -122.415, tMs: 1_700_000_600_000 },
    ];

    const result = localGeoFeatures({ stop, trail });
    expect(result.trail).not.toBeNull();
    const t = result.trail!;

    expect(t.count).toBe(3);

    const expectedCentroid = {
      lat: (trail[0].lat + trail[1].lat + trail[2].lat) / 3,
      lng: (trail[0].lng + trail[1].lng + trail[2].lng) / 3,
    };
    expect(t.centroid.lat).toBeCloseTo(expectedCentroid.lat, 12);
    expect(t.centroid.lng).toBeCloseTo(expectedCentroid.lng, 12);

    const expectedPathLengthM = round1(
      expectedHaversine(trail[0].lat, trail[0].lng, trail[1].lat, trail[1].lng) +
        expectedHaversine(trail[1].lat, trail[1].lng, trail[2].lat, trail[2].lng),
    );
    expect(t.pathLengthM).toBeCloseTo(expectedPathLengthM, 5);

    const expectedNetDisplacementM = round1(
      expectedHaversine(trail[0].lat, trail[0].lng, trail[2].lat, trail[2].lng),
    );
    expect(t.netDisplacementM).toBeCloseTo(expectedNetDisplacementM, 5);

    const expectedWanderRadiusM = round1(
      Math.max(
        ...trail.map((p) => expectedHaversine(p.lat, p.lng, expectedCentroid.lat, expectedCentroid.lng)),
      ),
    );
    expect(t.wanderRadiusM).toBeCloseTo(expectedWanderRadiusM, 5);
  });

  it('spanMin is minutes between first/last tMs rounded to 0.1, and null when either tMs is missing', () => {
    const first = { lat: 37.77, lng: -122.42, tMs: 1_700_000_000_000 };
    const middle = { lat: 37.771, lng: -122.419 };
    const last = { lat: 37.773, lng: -122.415, tMs: 1_700_000_600_000 };

    const withTimes = localGeoFeatures({ stop, trail: [first, middle, last] });
    const expectedSpanMin = Math.round(((last.tMs - first.tMs) / 60_000) * 10) / 10;
    expect(withTimes.trail?.spanMin).toBe(expectedSpanMin);

    const noFirstTms = localGeoFeatures({
      stop,
      trail: [{ lat: first.lat, lng: first.lng }, middle, last],
    });
    expect(noFirstTms.trail?.spanMin).toBeNull();

    const noLastTms = localGeoFeatures({
      stop,
      trail: [first, middle, { lat: last.lat, lng: last.lng }],
    });
    expect(noLastTms.trail?.spanMin).toBeNull();
  });
});
