import * as logger from 'firebase-functions/logger';

export interface GeoCandidate {
  name:           string;
  types:          string[];
  distanceM:      number | null;
  prominenceRank: number;
}

export interface GeoResult {
  placeName:            string | null;
  placeAddress:         string | null;
  candidates:           GeoCandidate[];
  chosenProminenceRank: number | null;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function reverseGeocode(lat: number, lng: number): Promise<GeoResult> {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) {
    logger.warn('reverseGeocode: GOOGLE_PLACES_API_KEY not set — skipping');
    return { placeName: null, placeAddress: null, candidates: [], chosenProminenceRank: null };
  }

  const [placesResult, placeAddress] = await Promise.all([
    fetchPlaces(lat, lng, apiKey),
    fetchAddress(lat, lng, apiKey),
  ]);

  return {
    placeName:            placesResult.placeName,
    placeAddress,
    candidates:           placesResult.candidates,
    chosenProminenceRank: placesResult.chosenProminenceRank,
  };
}

const MEANINGFUL_PLACE_TYPES = new Set([
  'establishment', 'point_of_interest',
  'school', 'primary_school', 'secondary_school', 'university',
  'hospital', 'doctor', 'dentist', 'pharmacy',
  'restaurant', 'cafe', 'bar', 'food',
  'gym', 'park', 'sports_complex',
  'shopping_mall', 'store', 'supermarket',
  'place_of_worship', 'church', 'mosque', 'synagogue',
  'airport', 'train_station', 'bus_station',
  'library', 'museum', 'stadium',
  'gas_station', 'car_wash', 'car_repair',
]);

async function fetchPlaces(
  lat: number, lng: number, apiKey: string,
): Promise<{ placeName: string | null; candidates: GeoCandidate[]; chosenProminenceRank: number | null }> {
  const empty = { placeName: null, candidates: [] as GeoCandidate[], chosenProminenceRank: null };
  try {
    const url = 'https://places.googleapis.com/v1/places:searchNearby';
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'places.displayName,places.types,places.location',
      },
      body: JSON.stringify({
        locationRestriction: {
          circle: { center: { latitude: lat, longitude: lng }, radius: 150.0 },
        },
        maxResultCount: 10,
      }),
    });
    if (!resp.ok) {
      logger.warn('reverseGeocode: fetchPlaces HTTP error', { status: resp.status });
      return empty;
    }
    const json = await resp.json() as any;
    const places: any[] = json.places ?? [];
    const candidates: GeoCandidate[] = places
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.types?.some((t: string) => MEANINGFUL_PLACE_TYPES.has(t)))
      .map(({ p, i }) => ({
        name:  p.displayName?.text ?? '(unnamed)',
        types: (p.types ?? []).filter((t: string) => MEANINGFUL_PLACE_TYPES.has(t)),
        distanceM: (typeof p.location?.latitude === 'number' && typeof p.location?.longitude === 'number')
          ? Math.round(haversineMeters(lat, lng, p.location.latitude, p.location.longitude))
          : null,
        prominenceRank: i,
      }));
    const chosen = candidates[0] ?? null;
    return {
      placeName:            chosen?.name ?? null,
      candidates,
      chosenProminenceRank: chosen ? chosen.prominenceRank : null,
    };
  } catch (err: any) {
    logger.warn('reverseGeocode: fetchPlaces failed', { err: err?.message });
    return empty;
  }
}

async function fetchAddress(lat: number, lng: number, apiKey: string): Promise<string | null> {
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json` +
      `?latlng=${lat},${lng}&key=${apiKey}`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const json = await resp.json() as any;
    const results: any[] = json.results ?? [];
    const street = results.find(r =>
      r.types?.includes('street_address') || r.types?.includes('premise')
    );
    return (street ?? results[0])?.formatted_address ?? null;
  } catch (err: any) {
    logger.warn('reverseGeocode: fetchAddress failed', { err: err?.message });
    return null;
  }
}
