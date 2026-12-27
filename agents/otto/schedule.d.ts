/**
 * Otto's schedule: the shapes stored in `scheduleV2/current` and compiled into a day. The one copy.
 * Otto's functions and kiosk use it, and so does Life, which edits the schedule over the Exchange. It holds only
 * types, so nothing of it is in any deployed package.
 *
 * Otto stores rules + inputs and COMPILES the timeline (functions/src/lib/scheduleV2/compile.ts). A flexible
 * thing ("Block") is pinned by an anchor/placement, not a clock time, and its behavior comes from four
 * orthogonal axes: duration, placement, movability, tag.
 */

export type HHMM = string; // "18:00", local to the schedule's tz
export type YYYYMMDD = string; // "2026-09-18"
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0=Sun … 6=Sat

/** Structural template for a day: weekday-school vs weekend/holiday-open. */
export type FrameId = 'school' | 'open' | 'friday' | 'sunday';

/**
 * Category label — the ONE list that stops growing, because L2 one-offs target a tag
 * (or id/frame) rather than editing individual blocks. Open-ended on purpose.
 */
export type Tag =
  | 'school'
  | 'school-prep'
  | 'meal'
  | 'hw'
  | 'hygiene'
  | 'activity'
  | 'wind-down'
  | 'sleep'
  | 'free'
  | (string & {});

/** Semantic category → the kiosk's accent color. */
export type PhaseKind =
  | 'getready'
  | 'school'
  | 'rec'
  | 'hw'
  | 'dinner'
  | 'sport'
  | 'evening'
  | 'bed'
  | 'free';

export interface PhaseTask {
  id: string;
  label: string;
  hint?: string; // e.g. "homework · lunch · water"
}

/* ─────────────────────────── the four axes ──────────────────────────────── */

/**
 * What the resolver may do to a flexible block when the day gets tight. Overflow order
 * is: compress compressibles → drop optionals → then flag (never touch fixed/bumpable).
 */
export type Movability =
  | 'fixed' // never moves (the school block, the practice itself, lights-out)
  | 'bumpable' // slides earlier/later to make room, but ALWAYS happens (dinner, homework)
  | 'optional' // may be DROPPED under overflow (rec time)
  | 'compressible'; // may shrink toward minDuration before anything else gives (shower)

/**
 * How a flexible block is pinned in time — usually NOT a clock time. The resolver turns
 * these into concrete times when it flows the day.
 */
export type Placement =
  | { at: HHMM } // pinned to a clock time (rare in baseline; e.g. a family dinner)
  | { prefer: HHMM } // SOFT target time — placed here unless a bump pushes it (dinner prefers 6pm)
  | { afterWake: number } // N minutes after the wake anchor
  | { after: Tag | string; gap?: number } // right after "school" / after the "dinner" block
  | { endBefore: Tag | string; gap?: number } // ends `gap` before a ref STARTS (get-ready ends at school start → a half day slides it later)
  | { beforeSleep: number } // starts N minutes before lights-out (wind-down)
  | { window: [Tag | HHMM, Tag | HHMM] }; // somewhere between two refs (dinner..bed)

/**
 * Ordering constraints. `after`/`before` are HARD (HW is always after dinner). `ambiguous`
 * is the AMBIGUITY / flip hook: an ordering that is a genuine preference, not a rule.
 *
 * Read `ambiguous` as: "this block goes {default} the `with` block." E.g. soccer practice
 * `{ with: 'dinner', default: 'after' }` ⇒ practice AFTER dinner ⇒ dinner ends up EARLY.
 * A per-occurrence flip (DayState.choices) swaps it → practice before dinner ⇒ dinner LATE.
 */
export interface Ordering {
  after?: string[]; // ids/tags this must follow
  before?: string[]; // ids/tags this must precede
  ambiguous?: { with: string; default: 'before' | 'after' };
}

/** How a block may be marked done early (→ it drops and the day re-compacts). */
export type SatisfySource = 'time' | 'kid' | 'caregiver';

/** Runway + get-ready checklist, nested under a block. */
export interface Prep {
  prepBuffer?: number; // minutes of get-ready runway before travel
  travelBuffer?: number; // minutes of travel before the block starts
  tasks?: PhaseTask[]; // get-ready checklist (shown on the get-ready TILE screen)
  prep?: string; // one-line "bring" prose (else derived from tasks)
  confirm?: boolean; // blocking "is it done?" lock (homework)
}

/* ─────────────────────────── the unit ───────────────────────────────────── */

/** A flexible thing the resolver places between the walls. */
export interface Block {
  id: string;
  label: string;
  kind: PhaseKind; // → accent color
  tag: Tag; // what L2 ops target
  frame?: FrameId; // structural membership → a frame-swap wipes it in one op
  duration: number; // typical minutes
  minDuration?: number; // floor for `compressible`
  move: Movability;
  /**
   * The block's OWN default direction when a wall/fixture displaces it — the "standard
   * default" (dinner almost always goes 'earlier'; homework 'later'). Applies to any wall
   * with no explicit opinion about this block. Overridden per-tag by a fixture's `bump`,
   * and flipped at runtime for ambiguous pairs (DayState.choices). Unset ⇒ 'later'.
   */
  bumpBias?: 'earlier' | 'later';
  place: Placement;
  order?: Ordering;
  detail?: string; // prose shown while current ("Math, English, 20 min reading")
  prep?: Prep;
  satisfyBy?: SatisfySource[]; // default ['time','kid']
}

/** A hard wall at a fixed clock time. `block` spans at→end. */
export interface Anchor {
  id: string;
  label: string;
  tag: Tag;
  frame?: FrameId;
  role: 'wake' | 'sleep' | 'block';
  at: HHMM;
  end?: HHMM;
}

/* ─────────────────────────── L0 baseline ────────────────────────────────── */

export interface Frame {
  id: FrameId;
  wake: HHMM; // the day's opening wall
  sleep: HHMM; // lights-out (never moves)
  anchors: Anchor[]; // school block, etc. (open frame: none)
  blocks: Block[]; // the flexible routine for this frame
}

export interface Baseline {
  frames: Record<FrameId, Frame>;
  dayFrame: Record<string, FrameId>; // weekday "0".."6" → frame
  /**
   * Reward economy (the "bedtime bank"): earned tokens push lights-out later, capped.
   * OPTIONAL and inert when absent — the pipe exists so the feature can be turned on by
   * config + wiring the earning triggers, without new plumbing. See DayState.tokens.
   */
  tokenPolicy?: {
    bedtimeMinutesPerToken: number; // minutes of later bedtime per earned token
    bedtimeMaxBonus: number; // cap on the total bedtime extension (minutes)
  };
}

/* ─────────────────────────── L1 schedule ────────────────────────────────── */

/** A quasi-regular commitment (practice, games, after-school events). */
export interface Fixture {
  id: string;
  label: string;
  kind: PhaseKind;
  tag: Tag;
  duration: number;
  recur: { days: Weekday[]; pick?: 'one' | 'all' }; // practice: [1,3] pick 'one'; game: [0]
  at?: HHMM | 'varies'; // fixed-ish, or 'varies' → set per Occurrence
  detail?: string; // prose shown while the event is current
  prep?: Prep;
  /**
   * How this fixture displaces bumpable baseline items — which side it pushes them to
   * ("dinner early, HW late" = { before: ['meal'], after: ['hw'] }). Never skips them.
   * The `before`/`after` split is what an ambiguity flip can later move between.
   */
  bump?: { before?: Tag[]; after?: Tag[] };
  order?: Ordering; // e.g. ambiguous.with 'dinner'
  /** Tags pulled to immediately after this fixture, before other post-fixture blocks
   *  (a sport → shower right after it, ahead of homework). */
  aftercare?: Tag[];
  /**
   * A once-weekly class that can be MOVED to a makeup day when skipped. The kiosk offers a
   * "skip → makeup" action; the resolver then relocates it (an occurrence on the makeup day
   * already drops the recur-day instance that week).
   */
  makeup?: { day: Weekday; at: HHMM };
}

/** This week's concrete instance of a fixture — the small per-week input. */
export interface Occurrence {
  fixtureId: string;
  date: YYYYMMDD;
  at?: HHMM; // this week's actual time (a game's kickoff)
  skip?: boolean; // rained out / canceled this week
}

/* ─────────────────────────── L2 one-offs ────────────────────────────────── */

export type TargetRef = { tag: Tag } | { id: string } | { frame: FrameId };

/** Effect ops — a closed, small set; everything targets a tag/id/frame. */
export type Effect =
  | { op: 'setFrame'; frame: FrameId } // holiday → 'open'
  | { op: 'adjustSchool'; start?: HHMM; end?: HHMM; wake?: HHMM } // delayed open / half day
  | { op: 'replace'; target: TargetRef; with: Block } // an early family dinner
  | { op: 'cancel'; target: TargetRef } // rain cancels the game
  | { op: 'insert'; block: Block }; // add a one-off event

export interface OneOff {
  id: string;
  date: YYYYMMDD;
  label: string;
  source?: 'manual' | 'calendar';
  calendarUid?: string;
  /**
   * A 'note' one-off is a top-bar REMINDER, not a timed calendar event — "wear green",
   * "spirit week", "picture day". It patches nothing (`ops: []`), so the compiler ignores
   * it; the kiosk renders it in its reminder lane (kiosk headline.ts `dayReminders`).
   * Absent ⇒ a normal event one-off. `scope` is the note's span: 'day' (default) = that
   * date; 'week' = the whole week it falls in (spirit week), so it survives the prune and
   * shows all week.
   */
  kind?: 'note';
  scope?: 'day' | 'week';
  ops: Effect[];
}

/* ─────────────────────── runtime signals (HIL) ──────────────────────────── */

/** Per-date, mutable at runtime — what steers TODAY's compile. */
export interface DayState {
  date: YYYYMMDD;
  done: string[]; // block ids marked complete early → drop + re-compact ("already showered")
  choices: Record<string, 'before' | 'after'>; // ambiguity flips, keyed by ordering-pair id
  skipped?: string[]; // block ids explicitly skipped → drop + re-compact (recorded as skipped, not done)
  held?: boolean; // the global "bathroom button" pause — Otto stops nagging / moving on (kiosk-facing; compile ignores it)
  tokens?: number; // reward-economy balance earned today → feeds tokenPolicy (later-bedtime bank)
}

/* ─────────────────────────── compiler output ────────────────────────────── */

export interface Flag {
  code: 'overflow' | 'infeasible';
  message: string;
}
