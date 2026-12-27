import * as logger from 'firebase-functions/logger';
import { runScript, runInlinePython, registerScript, listScripts } from './sandbox-client';
import { localGeoFeatures, type GeoFeatures, type GeoFeaturesInput } from '../utils/geo';

export const GEO_FEATURES_SCRIPT_ID = 'geo-features-v1';

export const GEO_FEATURES_PYTHON = `
import math

EARTH_RADIUS_M = 6371000.0

def _haversine(lat1, lng1, lat2, lng2):
    d_lat = math.radians(lat2 - lat1)
    d_lng = math.radians(lng2 - lng1)
    a = (math.sin(d_lat / 2) ** 2
         + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lng / 2) ** 2)
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(a)))

def _round1(x):
    return round(x * 10) / 10

stop = inputs.get('stop') or {}
places = inputs.get('places') or []
trail = inputs.get('trail') or []

distances = {}
nearest = None
for p in places:
    d = _haversine(stop['lat'], stop['lng'], p['lat'], p['lng'])
    distances[p['id']] = _round1(d)
    if nearest is None or d < nearest['distanceM']:
        nearest = {'id': p['id'], 'distanceM': _round1(d)}

trail_features = None
if len(trail) > 0:
    c_lat = sum(t['lat'] for t in trail) / len(trail)
    c_lng = sum(t['lng'] for t in trail) / len(trail)
    wander = 0.0
    for t in trail:
        d = _haversine(t['lat'], t['lng'], c_lat, c_lng)
        if d > wander:
            wander = d
    path_len = 0.0
    for i in range(1, len(trail)):
        path_len += _haversine(trail[i-1]['lat'], trail[i-1]['lng'], trail[i]['lat'], trail[i]['lng'])
    first, last = trail[0], trail[-1]
    net = _haversine(first['lat'], first['lng'], last['lat'], last['lng'])
    span_min = None
    if first.get('tMs') is not None and last.get('tMs') is not None:
        span_min = round(((last['tMs'] - first['tMs']) / 60000.0) * 10) / 10
    trail_features = {
        'count': len(trail),
        'centroid': {'lat': c_lat, 'lng': c_lng},
        'wanderRadiusM': _round1(wander),
        'netDisplacementM': _round1(net),
        'pathLengthM': _round1(path_len),
        'spanMin': span_min,
    }

result = {'distancesM': distances, 'nearest': nearest, 'trail': trail_features}
`.trim();

const GEO_FEATURES_DESCRIPTION =
  'Geo toolkit for Rupert: haversine distances stop→known places (nearest), and ' +
  'trail-shape features (centroid, wander radius, net displacement, path length, span). ' +
  'inputs={stop:{lat,lng}, places?:[{id,lat,lng}], trail?:[{lat,lng,tMs?}]}. Pure stdlib.';

let _scriptRegistered: boolean | null = null;

async function isScriptRegistered(): Promise<boolean> {
  if (_scriptRegistered !== null) return _scriptRegistered;
  try {
    const { scripts } = await listScripts();
    _scriptRegistered = Array.isArray(scripts)
      && scripts.some((s: any) => s?.scriptId === GEO_FEATURES_SCRIPT_ID && s?.status === 'active');
  } catch {
    _scriptRegistered = false;
  }
  return _scriptRegistered;
}

export async function computeGeoFeatures(input: GeoFeaturesInput): Promise<GeoFeatures> {
  try {
    if (await isScriptRegistered()) {
      const r = await runScript(GEO_FEATURES_SCRIPT_ID, input as unknown as object, 30, {surface:'life.geo-features'});
      if (r.ok && r.result) return r.result as GeoFeatures;
      logger.warn('computeGeoFeatures: registered script returned not-ok, falling back inline', { error: r.error });
    }
    const r = await runInlinePython(GEO_FEATURES_PYTHON, input as unknown as object, 30, {surface:'life.geo-features'});
    if (r.ok && r.result) return r.result as GeoFeatures;
    logger.warn('computeGeoFeatures: inline run not-ok, using TS mirror', { error: r.error });
  } catch (err: any) {
    logger.warn('computeGeoFeatures: sandbox unreachable, using TS mirror', { err: err?.message });
  }
  return localGeoFeatures(input);
}

export async function proposeGeoFeaturesScript(): Promise<{ ok: boolean; status: string; reviewUrl: string }> {
  const res = await registerScript(GEO_FEATURES_SCRIPT_ID, GEO_FEATURES_PYTHON, GEO_FEATURES_DESCRIPTION);
  logger.info('proposeGeoFeaturesScript: registration proposed', { status: res.status, reviewUrl: res.reviewUrl });
  _scriptRegistered = null;
  return res;
}
