import { ACCENT } from '../data/accents';
import type { DayOverride, Phase } from '../types';

/** "HH:mm" → minutes past local midnight. */
export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function nowMinutes(now: Date): number {
  return now.getHours() * 60 + now.getMinutes();
}

/* ─────────────────────────── runway / milestones ─────────────────────────── */

/**
 * An event's lead-time runway, derived from `prepBuffer` + `travelBuffer`:
 *   get-ready = start − prep − travel   (gather your stuff)
 *   go        = start − travel          (head out the door)
 * A phase with neither buffer has no runway (a plain block you just enter).
 */
export interface Runway {
  prep: number;
  travel: number;
  startM: number;
  getReadyM: number;
  goM: number;
  hasRunway: boolean;
}

export function runwayOf(p: Phase): Runway {
  const prep = p.prepBuffer ?? 0;
  const travel = p.travelBuffer ?? 0;
  const startM = toMinutes(p.start);
  return {
    prep,
    travel,
    startM,
    getReadyM: startM - prep - travel,
    goM: startM - travel,
    hasRunway: prep + travel > 0,
  };
}

/** The one-line prose "bring" summary for the tile / leave alarm. */
export function prepProse(p: Phase): string | null {
  if (p.prep) return p.prep;
  if (p.tasks && p.tasks.length > 0) return p.tasks.map((t) => t.label).join(' · ');
  return null;
}

/**
 * The "get ready" window of a phase that carries a checklist — the ONLY stretch
 * where the home tile shows tickable checkboxes (a GET READY screen). Two shapes:
 *   • an EVENT with a runway (soccer): the window is [start−prep−travel, start−travel]
 *     — you prep, then it's "time to leave" and the checkboxes are gone.
 *   • a dedicated get-ready phase (the morning routine): tasks but no buffers, so the
 *     window is the phase itself [start, end].
 * A phase with no tasks has no window (a plain event/activity is never a checkbox
 * screen). Returns minutes-of-day bounds, end-exclusive.
 */
export function getReadyWindow(p: Phase): { start: number; end: number } | null {
  if (!p.tasks || p.tasks.length === 0) return null;
  const r = runwayOf(p);
  // The checklist stays available until the event ITSELF starts — "time to leave" (goM) is
  // a louder nudge inside the window, not a close. Only the hard event ends get-ready.
  if (r.hasRunway) return { start: r.getReadyM, end: r.startM };
  const end = p.end ? toMinutes(p.end) : r.startM + 60;
  return { start: r.startM, end };
}

/* ───────────────────────────── base phase view ──────────────────────────── */

export interface PhaseView {
  current: Phase | null;
  next: Phase | null;
  minsToNext: number | null; // minutes until next phase starts
  alert: boolean; // within next.leadMinutes of the transition
  progressPct: number; // 0..1 through the current phase
}

/** Derive the raw current/next phase and progress from the wall clock. */
export function computePhaseView(phases: Phase[], now: Date): PhaseView {
  const t = nowMinutes(now);
  const sorted = [...phases].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));

  let current: Phase | null = null;
  for (const p of sorted) {
    if (toMinutes(p.start) <= t) current = p;
  }
  const next = sorted.find((p) => toMinutes(p.start) > t) ?? null;

  let progressPct = 0;
  if (current) {
    const s = toMinutes(current.start);
    const e = current.end ? toMinutes(current.end) : next ? toMinutes(next.start) : s + 60;
    progressPct = e > s ? Math.min(1, Math.max(0, (t - s) / (e - s))) : 0;
  }

  const minsToNext = next ? toMinutes(next.start) - t : null;
  const alert =
    next != null &&
    next.leadMinutes != null &&
    minsToNext != null &&
    minsToNext >= 0 &&
    minsToNext <= next.leadMinutes;

  return { current, next, minsToNext, alert, progressPct };
}

/* ───────────────────────── block state machine ──────────────────────────── */

/**
 * A block's live state — the state-not-clock core. `done`/`skipped` never appear here (the
 * compiler drops them and re-compacts). Hard walls and ambient beats just run
 * upcoming→now→past; a soft GOAL persists as `waiting` past its window, and ONLY a hard wall
 * closes an open goal (`missed`, a recorded outcome — never a silent "done").
 */
export type BlockState = 'upcoming' | 'now' | 'waiting' | 'missed' | 'past';

/**
 * A HARD WALL — a real-world event (school, soccer, an appointment) that happens at its
 * time. Trusts the resolver's `hard` flag, falling back to kind for v1/ad-hoc phases. Walls
 * close open goals and never "wait".
 */
export function isHardPhase(p: Phase): boolean {
  return p.hard === true || p.kind === 'school' || p.kind === 'sport';
}

/**
 * A soft GOAL that persists as "⏳ waiting" until it is ticked off (get-ready, homework,
 * shower, dinner, reading, wind-down). Authoritative from the resolver's `goal` flag — the
 * compiler decides (a checklist, a confirm-lock, or a movable block); a fixed ambient beat
 * (wake up, breakfast) is not a goal and passes quietly.
 */
export function isGoalPhase(p: Phase): boolean {
  return p.goal === true;
}

export interface ClassifiedPhase {
  phase: Phase;
  state: BlockState;
}

/**
 * Classify every phase at `now`. The clock PROMPTS; it never completes a soft goal. Past its
 * window an open goal is `waiting` (amber), and only a hard wall that opens at/after it and
 * has already started closes it (`missed`). Hard walls + ambient beats run upcoming→now→past.
 */
export function classifyDay(phases: Phase[], now: Date): ClassifiedPhase[] {
  const t = nowMinutes(now);
  const wallStarts = phases.filter(isHardPhase).map((w) => toMinutes(w.start));
  return phases.map((p) => {
    const start = toMinutes(p.start);
    const end = p.end ? toMinutes(p.end) : start;
    let state: BlockState;
    if (t < start) state = 'upcoming';
    else if (!isGoalPhase(p)) state = t < end ? 'now' : 'past'; // wall / ambient beat
    else if (t < end) state = 'now'; // soft goal, still in its window
    else {
      // Past its window and still open. A hard wall that opens at/after this goal and has
      // already started closes it (missed); otherwise it waits.
      const closed = wallStarts.some((ws) => ws >= start && t >= ws);
      state = closed ? 'missed' : 'waiting';
    }
    return { phase: p, state };
  });
}

/* ───────────────────────── merged guidance (the tile) ───────────────────── */

/** What the tile's countdown is pointing at right now. */
export type CountdownTo = 'getready' | 'go' | 'start';

export interface Countdown {
  to: CountdownTo;
  mins: number; // minutes until that milestone
  alert: boolean; // true → the actionable (amber) window
}

/**
 * The merged NOW + NEXT the guidance tile renders. `current` is nulled once the
 * active phase has ended (a gap between phases, or the day is done) so the tile
 * never shows a stale "100% through" block. `countdown` targets the next
 * ACTIONABLE milestone (get-ready → go → start for events; start for plain phases).
 */
export interface Guidance {
  current: Phase | null;
  next: Phase | null;
  progressPct: number;
  allDone: boolean; // nothing now and nothing left today
  countdown: Countdown | null;
  /**
   * When set, `now` is inside this phase's get-ready window → the tile is a GET
   * READY screen (tickable checkboxes + reward), regardless of the current phase.
   * This is the ONLY place the tile shows checkboxes.
   */
  getReady: Phase | null;
  minsToLeave: number | null; // minutes until "time to leave" (the "go" nudge, or school)
  /**
   * Soft goals past their window and still open — "⏳ waiting on you" (oldest overdue
   * first). The clock never finished them; only a tap (or a hard wall) can. The tile
   * surfaces these instead of ever claiming the day is done.
   */
  waiting: Phase[];
}

export function guidanceFor(phases: Phase[], now: Date): Guidance {
  const base = computePhaseView(phases, now);
  const t = nowMinutes(now);

  const ended = !!(base.current?.end && t >= toMinutes(base.current.end));
  const current = ended ? null : base.current;

  // Soft goals past their window and still open, oldest-overdue first (state-not-clock).
  const waiting = classifyDay(phases, now)
    .filter((c) => c.state === 'waiting')
    .map((c) => c.phase)
    .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));

  // "All done" means nothing ahead AND nothing still open — Otto never says "nice work"
  // while a goal (homework!) is still waiting.
  const allDone = base.next == null && current == null && waiting.length === 0;

  // A get-ready window (checkbox screen) takes over the tile when it's active — it
  // overlays free time / the current phase, since prepping is the actionable thing.
  let getReady: Phase | null = null;
  let minsToLeave: number | null = null;
  for (const p of phases) {
    const w = getReadyWindow(p);
    if (w && w.start <= t && t < w.end) {
      getReady = p;
      const r = runwayOf(p);
      minsToLeave = r.hasRunway ? r.goM - t : w.end - t; // runway: until "go"; morning: until school
      break;
    }
  }

  let countdown: Countdown | null = null;
  if (base.next) {
    const r = runwayOf(base.next);
    if (r.hasRunway) {
      if (t < r.getReadyM) countdown = { to: 'getready', mins: r.getReadyM - t, alert: false };
      else if (t < r.goM) countdown = { to: 'go', mins: r.goM - t, alert: true };
      else countdown = { to: 'start', mins: r.startM - t, alert: true };
    } else {
      const mins = r.startM - t;
      const lead = base.next.leadMinutes ?? 0;
      countdown = { to: 'start', mins, alert: lead > 0 && mins <= lead };
    }
  }

  return { current, next: base.next, progressPct: base.progressPct, allDone, countdown, getReady, minsToLeave, waiting };
}

/* ─────────────────────────── alarms (milestones) ────────────────────────── */

export type MilestoneKind = 'getready' | 'go' | 'confirm' | 'transition';

export interface Milestone {
  at: number; // minutes past midnight the alarm should fire
  kind: MilestoneKind;
  phase: Phase;
}

/**
 * Every alarm the day should raise, in fire order. Alarms are bare alerts — NO
 * checkboxes ever (the checklist lives on the get-ready TILE, not the alarm). Per
 * phase (first match wins):
 *   • confirm (homework)       → a blocking lock at start.
 *   • event with a runway      → a "get ready" alarm at start−prep−travel (lands on
 *                                the get-ready checkbox screen), plus a "time to
 *                                leave" alarm at start−travel when that's distinct.
 *   • prep phase (has tasks,   → a "get ready" alarm at its own start (it IS the
 *     no runway; the morning)    prep; lands on the checkbox screen).
 *   • plain phase              → a gentle transition nudge at start.
 * Free-time phases are skipped entirely (entering free time never grabs the screen).
 * A runway event fires no separate start nudge — its leave/get-ready alarms cover it.
 */
export function milestonesForDay(phases: Phase[]): Milestone[] {
  const out: Milestone[] = [];
  for (const p of phases) {
    if (p.kind === 'free') continue; // entering free time never grabs the screen
    const r = runwayOf(p);
    if (p.confirm) {
      out.push({ at: r.startM, kind: 'confirm', phase: p });
    } else if (r.hasRunway) {
      out.push({ at: r.getReadyM, kind: 'getready', phase: p });
      if (r.goM > r.getReadyM) out.push({ at: r.goM, kind: 'go', phase: p });
    } else if (p.tasks && p.tasks.length > 0) {
      out.push({ at: r.startM, kind: 'getready', phase: p });
    } else {
      out.push({ at: r.startM, kind: 'transition', phase: p });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/* ────────────────────────── free-time gap filling ───────────────────────── */

/**
 * Make free time explicit: insert a "Free time" phase into any gap where a
 * scheduled event has ended and the next one hasn't started yet. An event never
 * "runs into" the next — once its `end` passes, the day reverts to free time until
 * the next thing. So a real event **must** carry an `end`; a phase with no `end`
 * (free time itself, or the last "chill" block) can't open a gap and just runs to
 * whatever's next. We don't insert before another free phase (no double "Free
 * time"); leading/trailing time is handled by the tile's own free / all-done states.
 */
export function withFreeTime(phases: Phase[]): Phase[] {
  const sorted = [...phases].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  const out: Phase[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    out.push(p);
    const nxt = sorted[i + 1];
    if (p.end && nxt && nxt.kind !== 'free' && toMinutes(p.end) < toMinutes(nxt.start)) {
      out.push({
        id: `free-${p.end.replace(':', '')}`,
        label: 'Free time',
        kind: 'free',
        start: p.end,
        end: nxt.start,
        accent: ACCENT.free,
        detail: `Nothing scheduled — you're free until ${nxt.label.toLowerCase()}.`,
      });
    }
  }
  return out;
}

/* ─────────────────────── day rail: base states + events ─────────────────── */

/**
 * The underlying condition at a moment — NOT an event. Free / school / sleep are the
 * fallbacks the day rests on; events (dinner, homework, …) sit on top of them. The rail
 * renders these as colored background bands, so the day reads as a real timeline instead
 * of a row of equal chips padded out with "Free time" tiles.
 */
export type BaseState = 'free' | 'school' | 'sleep';

export type DaySegment =
  | { type: 'event'; phase: Phase; startM: number; endM: number }
  | { type: 'base'; state: BaseState; startM: number; endM: number };

/**
 * Lay the day out as base bands with events between them. `free`/`school`/`sleep` phases
 * are treated as base states (background), never as event tiles; everything else is an
 * event placed at its real time. The window spans wake→bedtime (extended to cover any
 * event that spills past), so gaps reflect actual elapsed time.
 */
export function daySegments(phases: Phase[], wakeM: number, bedM: number): DaySegment[] {
  const events = phases
    .filter((p) => p.kind !== 'free' && p.kind !== 'school')
    .map((p) => ({ phase: p, startM: toMinutes(p.start), endM: p.end ? toMinutes(p.end) : toMinutes(p.start) }))
    .sort((a, b) => a.startM - b.startM);

  const school = phases.find((p) => p.kind === 'school' && p.end);
  const schoolSpan = school?.end ? { s: toMinutes(school.start), e: toMinutes(school.end) } : null;

  const firstStart = events.length ? events[0].startM : wakeM;
  const lastEnd = events.length ? Math.max(...events.map((e) => e.endM)) : bedM;
  const W0 = Math.min(wakeM, firstStart);
  const W1 = Math.max(bedM, lastEnd);

  const baseAt = (m: number): BaseState =>
    m < wakeM || m >= bedM ? 'sleep' : schoolSpan && m >= schoolSpan.s && m < schoolSpan.e ? 'school' : 'free';

  const bounds = new Set<number>([W0, W1, wakeM, bedM]);
  if (schoolSpan) {
    bounds.add(schoolSpan.s);
    bounds.add(schoolSpan.e);
  }

  const segs: DaySegment[] = [];
  const emitBase = (a: number, b: number) => {
    if (b <= a) return;
    const cuts = [...bounds].filter((x) => x > a && x < b).sort((x, y) => x - y);
    let c = a;
    for (const x of [...cuts, b]) {
      if (x > c) segs.push({ type: 'base', state: baseAt((c + x) / 2), startM: c, endM: x });
      c = x;
    }
  };

  let cursor = W0;
  for (const ev of events) {
    if (ev.startM > cursor) emitBase(cursor, ev.startM);
    segs.push({ type: 'event', phase: ev.phase, startM: ev.startM, endM: ev.endM });
    cursor = Math.max(cursor, ev.endM);
  }
  if (cursor < W1) emitBase(cursor, W1);
  return segs;
}

/* ─────────────────────── per-date override resolution ───────────────────── */

/** Local "YYYY-MM-DD" for an override key (matches the routine's local dates). */
export function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Resolve the phases for a specific date: the weekly template for that weekday,
 * patched by any per-date override (remove ids, upsert-by-id, or replace the whole
 * day). See DayOverride. The result is sorted by start time.
 */
export function resolveDayPhases(
  week: Record<string, Phase[]> | null | undefined,
  overrides: Record<string, DayOverride> | null | undefined,
  date: Date,
): Phase[] {
  const base = week?.[String(date.getDay())] ?? [];
  const ov = overrides?.[dateKey(date)];
  const sort = (ps: Phase[]) => [...ps].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));

  if (!ov) return sort(base);
  if (ov.replaceDay) return sort(ov.upsert ?? []);

  const removed = new Set(ov.remove ?? []);
  const out = base.filter((p) => !removed.has(p.id));
  for (const u of ov.upsert ?? []) {
    const i = out.findIndex((p) => p.id === u.id);
    if (i >= 0) out[i] = u;
    else out.push(u);
  }
  return sort(out);
}

/* ─────────────────────────────── formatters ─────────────────────────────── */

/** Compact countdown, e.g. 134 → "2h 14m", 9 → "9m", ≤0 → "now". */
export function fmtCountdown(mins: number): string {
  if (mins <= 0) return 'now';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m}m`;
}

/** "14:30" → "2:30 PM" for display. */
export function fmt12(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 || 12;
  return `${hh}:${m.toString().padStart(2, '0')} ${ampm}`;
}
