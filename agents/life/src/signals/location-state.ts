import { db } from '../firestore/admin';
import {
  classifyInstant, isAtHome, summarize, awayFrom, foldStaticIntoOpen,
  type Fix, type EvalPeriod, type LocationSignalConfig,
} from '../location/location-signal';

import { RAW } from '../signals/raw-collections';

export interface LocationSignalState {
  open:        Fix[] | null;
  staticBuf:   Fix[];
  movingSince: number | null;
  lastFix:     Fix | null;
  updatedAtMs: number;

  awayBuf?:    Fix[];
}

export function emptyState(): LocationSignalState {
  return { open: null, staticBuf: [], movingSince: null, lastFix: null, updatedAtMs: 0, awayBuf: [] };
}

const MAX_OPEN_FIXES = 2000;
const MAX_STATIC_BUF = 200;

export interface ProcessResult {
  state:  LocationSignalState;
  closed: EvalPeriod | null;
}

export function processFix(
  fix: Fix,
  prevState: LocationSignalState,
  cfg: LocationSignalConfig,
  home: { lat: number; lng: number },
): ProcessResult {
  const T_settle = cfg.T_settle_min * 60000;
  const T_leave = cfg.T_leave_min * 60000;
  const maxPeriod = cfg.max_period_hours * 3_600_000;

  let open = prevState.open ? [...prevState.open] : null;
  let staticBuf = [...prevState.staticBuf];
  let movingSince = prevState.movingSince;
  let awayBuf = [...(prevState.awayBuf ?? [])];
  const prev = prevState.lastFix;
  let closed: EvalPeriod | null = null;

  const atHome = isAtHome(fix, home, cfg.home_radius_m);
  const instant = classifyInstant(prev, fix, cfg);

  if (atHome) {
    if (open && open.length) closed = summarize(open, 'static', 'home', cfg);
    open = null;
    staticBuf = [];
    movingSince = null;
    awayBuf = [];
  } else if (instant === 'moving') {
    if (movingSince === null) movingSince = fix.tMs;
    if (open && fix.tMs - movingSince >= T_leave) {
      closed = summarize(open, 'static', 'moved', cfg);
      open = null;
      staticBuf = [];
    } else {
      staticBuf = [];
    }
    awayBuf = [];
  } else if (instant === 'static') {
    movingSince = null;
    staticBuf.push(fix);
    if (staticBuf.length > MAX_STATIC_BUF) staticBuf = staticBuf.slice(-MAX_STATIC_BUF);
    if (open) {
      const r = foldStaticIntoOpen(open, awayBuf, fix, cfg);
      if (r.closed) closed = r.closed;
      open = r.open.length > MAX_OPEN_FIXES ? r.open.slice(0, MAX_OPEN_FIXES) : r.open;
      awayBuf = r.awayBuf.slice(-MAX_STATIC_BUF);
      if (!closed && fix.tMs - open[0].tMs >= maxPeriod) {
        closed = summarize(open, 'static', 'maxDuration', cfg);
        open = null;
        staticBuf = [];
        awayBuf = [];
      }
    } else if (fix.tMs - staticBuf[0].tMs >= T_settle) {
      open = [...staticBuf];
    }
  } else {
    if (open) { if (open.length < MAX_OPEN_FIXES && !awayFrom(open, fix, cfg)) open.push(fix); }
    else if (staticBuf.length) { staticBuf.push(fix); if (staticBuf.length > MAX_STATIC_BUF) staticBuf = staticBuf.slice(-MAX_STATIC_BUF); }
  }

  return {
    state: { open, staticBuf, movingSince, lastFix: fix, updatedAtMs: fix.tMs, awayBuf },
    closed,
  };
}

export function replayIncremental(
  fixes: Fix[],
  cfg: LocationSignalConfig,
  home: { lat: number; lng: number },
): EvalPeriod[] {
  let state = emptyState();
  const periods: EvalPeriod[] = [];
  for (const f of [...fixes].sort((a, b) => a.tMs - b.tMs)) {
    const r = processFix(f, state, cfg, home);
    state = r.state;
    if (r.closed) periods.push(r.closed);
  }
  if (state.open && state.open.length) periods.push(summarize(state.open, 'static', 'end', cfg));
  return periods;
}

export async function loadSignalState(): Promise<LocationSignalState> {
  const snap = await db.collection(RAW.locationSignalState).doc('current').get();
  if (!snap.exists) return emptyState();
  const d = snap.data() as any;
  return {
    open:        Array.isArray(d.open) ? d.open : null,
    staticBuf:   Array.isArray(d.staticBuf) ? d.staticBuf : [],
    movingSince: typeof d.movingSince === 'number' ? d.movingSince : null,
    lastFix:     d.lastFix ?? null,
    updatedAtMs: typeof d.updatedAtMs === 'number' ? d.updatedAtMs : 0,
    awayBuf:     Array.isArray(d.awayBuf) ? d.awayBuf : [],
  };
}

export async function saveSignalState(state: LocationSignalState): Promise<void> {
  await db.collection(RAW.locationSignalState).doc('current').set(state);
}
