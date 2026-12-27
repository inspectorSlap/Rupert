export interface LocationSignalConfig {
  v_static_kmh:             number;
  T_settle_min:             number;
  T_leave_min:              number;
  home_radius_m:            number;
  min_meaningful_dwell_min: number;
  max_period_hours:         number;
  relocate_radius_m:        number;
  walk_spread_m:            number;
}

export const LOCATION_SIGNAL_DEFAULTS: LocationSignalConfig = {
  v_static_kmh:             5,
  T_settle_min:             3,
  T_leave_min:              4,
  home_radius_m:            200,
  min_meaningful_dwell_min: 5,
  max_period_hours:         12,
  relocate_radius_m:        300,
  walk_spread_m:            150,
};

export function resolveConfig(partial?: Record<string, number>): LocationSignalConfig {
  const out = { ...LOCATION_SIGNAL_DEFAULTS };
  if (partial) {
    for (const k of Object.keys(out) as (keyof LocationSignalConfig)[]) {
      const v = partial[k];
      if (typeof v === 'number' && !Number.isNaN(v)) out[k] = v;
    }
  }
  return out;
}

export interface Fix {
  lat:          number;
  lng:          number;
  tMs:          number;
  accuracyM?:   number;
  activity?:    string;
  stepsPerMin?: number;
  hrBpm?:       number;
  androidAuto?: boolean;
}

export type MovementState = 'moving' | 'static' | 'unknown';

export type CloseReason = 'moved' | 'home' | 'superseded' | 'maxDuration' | 'relocated' | 'end';

export interface EvalPeriod {
  startMs:           number;
  endMs:             number;
  dwellMin:          number;
  meaningful:        boolean;
  walk:              boolean;
  centroid:          { lat: number; lng: number };
  wanderRadiusM:     number;
  fixCount:          number;
  entryState:        MovementState;
  exitReason:        CloseReason;
  activityHistogram: Record<string, number>;
  meanAccuracyM:     number | null;
  atHome:            boolean;
}

const R = 6_371_000;
const toRad = (d: number) => (d * Math.PI) / 180;
export function haversineM(la1: number, lo1: number, la2: number, lo2: number): number {
  const dLa = toRad(la2 - la1), dLo = toRad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function classifyInstant(prev: Fix | null, cur: Fix, cfg: LocationSignalConfig): MovementState {
  const act = (cur.activity ?? '').toLowerCase();

  if (prev) {
    const dtH = (cur.tMs - prev.tMs) / 3_600_000;
    if (dtH > 0) {
      const distM       = haversineM(prev.lat, prev.lng, cur.lat, cur.lng);
      const noiseFloorM = Math.max(prev.accuracyM ?? 0, cur.accuracyM ?? 0, 25);
      const realDistM   = distM <= noiseFloorM ? 0 : distM;
      const speedKmh    = (realDistM / 1000) / dtH;
      return speedKmh >= cfg.v_static_kmh ? 'moving' : 'static';
    }
  }

  if (cur.androidAuto === true) return 'moving';
  if (act === 'in_vehicle' || act === 'on_bicycle' || act === 'running') return 'moving';
  if (act === 'still' || act === 'walking') return 'static';
  return 'unknown';
}

export function isAtHome(f: Fix, home: { lat: number; lng: number }, radiusM: number): boolean {
  return haversineM(f.lat, f.lng, home.lat, home.lng) <= radiusM;
}

function centroidOf(fixes: Fix[]): { lat: number; lng: number } {
  return { lat: fixes.reduce((s, f) => s + f.lat, 0) / fixes.length, lng: fixes.reduce((s, f) => s + f.lng, 0) / fixes.length };
}

export function awayFrom(place: Fix[], f: Fix, cfg: LocationSignalConfig): boolean {
  if (!place.length) return false;
  const c = centroidOf(place);
  return haversineM(c.lat, c.lng, f.lat, f.lng) > Math.max(cfg.relocate_radius_m, 2 * (f.accuracyM ?? 0));
}

export function foldStaticIntoOpen(open: Fix[], awayBuf: Fix[], f: Fix, cfg: LocationSignalConfig):
  { open: Fix[]; awayBuf: Fix[]; closed: EvalPeriod | null } {
  if (!awayFrom(open, f, cfg)) return { open: [...open, f], awayBuf: [], closed: null };
  const run = awayBuf.length && !awayFrom(awayBuf, f, cfg) ? [...awayBuf, f] : [f];
  if (f.tMs - run[0].tMs >= cfg.T_settle_min * 60000) {
    return { open: run, awayBuf: [], closed: summarize(open, 'static', 'relocated', cfg) };
  }
  return { open, awayBuf: run, closed: null };
}

export function isWalk(activityHistogram: Record<string, number>, fixCount: number, wanderRadiusM: number, cfg: LocationSignalConfig): boolean {
  return fixCount > 0 && (activityHistogram.walking ?? 0) === fixCount && wanderRadiusM > cfg.walk_spread_m;
}

export function summarize(fixes: Fix[], entryState: MovementState, exitReason: CloseReason, cfg: LocationSignalConfig): EvalPeriod {
  const startMs = fixes[0].tMs, endMs = fixes[fixes.length - 1].tMs;
  const cLat = fixes.reduce((s, f) => s + f.lat, 0) / fixes.length;
  const cLng = fixes.reduce((s, f) => s + f.lng, 0) / fixes.length;
  let wander = 0;
  for (const f of fixes) { const d = haversineM(f.lat, f.lng, cLat, cLng); if (d > wander) wander = d; }
  const acts: Record<string, number> = {};
  for (const f of fixes) { const k = (f.activity ?? 'unknown'); acts[k] = (acts[k] ?? 0) + 1; }
  const accs = fixes.map(f => f.accuracyM).filter((a): a is number => typeof a === 'number');
  const dwellMin = Math.round(((endMs - startMs) / 60000) * 10) / 10;
  const wanderRadiusM = Math.round(wander * 10) / 10;
  const walk = isWalk(acts, fixes.length, wanderRadiusM, cfg);
  return {
    startMs, endMs, dwellMin,
    meaningful: dwellMin >= cfg.min_meaningful_dwell_min && !walk,
    walk,
    centroid: { lat: cLat, lng: cLng },
    wanderRadiusM,
    fixCount: fixes.length,
    entryState,
    exitReason,
    activityHistogram: acts,
    meanAccuracyM: accs.length ? Math.round((accs.reduce((s, a) => s + a, 0) / accs.length) * 10) / 10 : null,
    atHome: false,
  };
}

export interface EngineResult {
  periods: EvalPeriod[];

  timeline: { tMs: number; instant: MovementState; atHome: boolean }[];
}

export function runLocationEngine(input: Fix[], cfg: LocationSignalConfig, home: { lat: number; lng: number }): EngineResult {
  const fixes = [...input].sort((a, b) => a.tMs - b.tMs);
  const periods: EvalPeriod[] = [];
  const timeline: EngineResult['timeline'] = [];

  const T_settle = cfg.T_settle_min * 60000;
  const T_leave = cfg.T_leave_min * 60000;
  const maxPeriod = cfg.max_period_hours * 3_600_000;

  let prev: Fix | null = null;
  let staticBuf: Fix[] = [];
  let open: Fix[] | null = null;
  let movingSince: number | null = null;
  let awayBuf: Fix[] = [];

  const closeOpen = (reason: CloseReason) => {
    if (open && open.length) periods.push(summarize(open, 'static', reason, cfg));
    open = null;
    staticBuf = [];
    awayBuf = [];
  };

  for (const f of fixes) {
    const atHome = isAtHome(f, home, cfg.home_radius_m);
    const instant = classifyInstant(prev, f, cfg);
    timeline.push({ tMs: f.tMs, instant, atHome });

    if (atHome) {
      closeOpen('home');
      staticBuf = [];
      movingSince = null;
      prev = f;
      continue;
    }

    if (instant === 'moving') {
      if (movingSince === null) movingSince = f.tMs;
      if (open && f.tMs - movingSince >= T_leave) closeOpen('moved');
      staticBuf = [];
      awayBuf = [];
    } else if (instant === 'static') {
      movingSince = null;
      staticBuf.push(f);
      if (open) {
        const r = foldStaticIntoOpen(open, awayBuf, f, cfg);
        if (r.closed) periods.push(r.closed);
        open = r.open; awayBuf = r.awayBuf;
        if (f.tMs - open[0].tMs >= maxPeriod) closeOpen('maxDuration');
      } else if (f.tMs - staticBuf[0].tMs >= T_settle) {
        open = [...staticBuf];
      }
    } else {
      if (open) { if (!awayFrom(open, f, cfg)) open.push(f); }
      else if (staticBuf.length) staticBuf.push(f);
    }

    prev = f;
  }

  closeOpen('end');
  return { periods, timeline };
}
