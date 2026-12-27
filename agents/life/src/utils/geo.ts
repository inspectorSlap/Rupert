export interface LatLng {
  lat: number;
  lng: number;
}

export interface TrailPoint extends LatLng {

  tMs?: number;
}

export interface PlacePoint extends LatLng {
  id: string;
}

export interface NearestPlace {
  id:        string;
  distanceM: number;
}

export interface TrailFeatures {

  count:            number;
  centroid:         LatLng;

  wanderRadiusM:    number;

  netDisplacementM: number;

  pathLengthM:      number;

  spanMin:          number | null;
}

export interface GeoFeatures {

  distancesM: Record<string, number>;

  nearest:    NearestPlace | null;

  trail:      TrailFeatures | null;
}

export interface GeoFeaturesInput {
  stop:   LatLng;
  places?: PlacePoint[];
  trail?:  TrailPoint[];
}

const EARTH_RADIUS_M = 6_371_000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function localGeoFeatures(input: GeoFeaturesInput): GeoFeatures {
  const { stop } = input;
  const places = input.places ?? [];
  const trail = input.trail ?? [];

  const distancesM: Record<string, number> = {};
  let nearest: NearestPlace | null = null;
  for (const p of places) {
    const d = haversineMeters(stop.lat, stop.lng, p.lat, p.lng);
    distancesM[p.id] = Math.round(d * 10) / 10;
    if (nearest === null || d < nearest.distanceM) {
      nearest = { id: p.id, distanceM: Math.round(d * 10) / 10 };
    }
  }

  let trailFeatures: TrailFeatures | null = null;
  if (trail.length > 0) {
    const centroid: LatLng = {
      lat: trail.reduce((s, t) => s + t.lat, 0) / trail.length,
      lng: trail.reduce((s, t) => s + t.lng, 0) / trail.length,
    };
    let wanderRadiusM = 0;
    for (const t of trail) {
      const d = haversineMeters(t.lat, t.lng, centroid.lat, centroid.lng);
      if (d > wanderRadiusM) wanderRadiusM = d;
    }
    let pathLengthM = 0;
    for (let i = 1; i < trail.length; i++) {
      const prev = trail[i - 1];
      const cur = trail[i];
      pathLengthM += haversineMeters(prev.lat, prev.lng, cur.lat, cur.lng);
    }
    const first = trail[0];
    const last = trail[trail.length - 1];
    const netDisplacementM = haversineMeters(first.lat, first.lng, last.lat, last.lng);
    const spanMin =
      first.tMs !== undefined && last.tMs !== undefined
        ? Math.round(((last.tMs - first.tMs) / 60_000) * 10) / 10
        : null;
    trailFeatures = {
      count: trail.length,
      centroid,
      wanderRadiusM: Math.round(wanderRadiusM * 10) / 10,
      netDisplacementM: Math.round(netDisplacementM * 10) / 10,
      pathLengthM: Math.round(pathLengthM * 10) / 10,
      spanMin,
    };
  }

  return { distancesM, nearest, trail: trailFeatures };
}
