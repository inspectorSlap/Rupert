/**
 * Otto Firestore schema — document shapes. All device writes go through callables; the device user has
 * read-only direct access (see firestore.rules).
 *
 * Admin-side Timestamps use `firebase-admin/firestore`. A web-SDK mirror for
 * the kiosk package can be derived from these in Phase 2.
 */
import type { Timestamp } from 'firebase-admin/firestore';

/* ───────────────────────── shared unions ───────────────────────── */

/** One of the settings' `parents`: 'dad' and 'mom' unless the family says otherwise. */
export type ParentId = string;

/** Who a kid-initiated message is aimed at: one parent, or 'both' for all of them, however many there are. */
export type NotifyTarget = ParentId | 'both';

/**
 * Urgency tiers for `notifyParents`.
 *  - 'normal'    — banner-level ping; rate-limited; respects quiet hours.
 *  - 'now'       — elevated ping (long-press on a Call button); rate-limited.
 *  - 'emergency' — bypasses the rate limit and marks the chosen target's email urgent.
 */
export type Urgency = 'normal' | 'now' | 'emergency';

export type MessageChannel = 'normal' | 'emergency';

/** How the kid reached out to a parent. */
export type ContactMethod = 'chat' | 'facechat' | 'email';

/* ─────────────────── appConfig/kiosk (singleton) ────────────────── */

export interface QuietHours {
  start: string; // "20:30"
  end: string;   // "06:45"
}

export interface KioskFeatures {
  chat: boolean;
  callDad: boolean;
  callMom: boolean;
  emergency: boolean;
  sandbox: boolean;
}

export interface AppConfig {
  version: string; // bumped on deploy → triggers soft reload
  theme: string;
  quietHours: QuietHours;
  features: KioskFeatures;
  mailTo?: ParentId[]; // who has an address, so the kiosk offers no one else; left out, it offers everyone
  scheduleEngine?: 'v1' | 'v2'; // which schedule the kiosk renders (v1 routine.week vs v2 compiled)
}

/* ───────────────────── checklists/{checklistId} ─────────────────── */

export interface ChecklistItem {
  id: string;
  label: string;
  icon: string;
  order: number;
}

export interface Schedule {
  rrule: string; // RFC 5545 RRULE
  tz: string;    // IANA tz, e.g. "America/New_York"
}

export interface Checklist {
  title: string;
  icon: string;
  schedule: Schedule;
  items: ChecklistItem[];
  gateOnComplete: string | null; // gateId this checklist unlocks
  active: boolean;               // flipped by evaluateSchedules
  activatedAt: Timestamp | null;
}

/* ──────────────────── checklistRuns/{runId} ─────────────────────── */

export interface ChecklistRun {
  checklistId: string;
  date: string; // "YYYY-MM-DD", local to the checklist's tz
  completedItems: string[];
  completedAt: Timestamp | null;
  onTime: boolean;
}

/* ────────────────────── reminders/{reminderId} ──────────────────── */

export type ReminderLevel = 'banner' | 'takeover';
export type ReminderState = 'idle' | 'firing' | 'acked' | 'snoozed';

/** Recurring (rrule) OR one-shot (at). */
export type ReminderSchedule = Schedule | { at: Timestamp };

export interface Reminder {
  title: string;
  body: string;
  icon: string;
  schedule: ReminderSchedule;
  level: ReminderLevel;
  requiresAck: boolean;
  state: ReminderState;
  snoozedUntil: Timestamp | null;
}

/* ────────────────────────── gates/{gateId} ──────────────────────── */

export type GateUnlockedBy = 'checklist' | 'parent' | 'schedule';

export interface Gate {
  label: string;
  unlocked: boolean;
  unlockedBy: GateUnlockedBy;
  autoLockAt: Timestamp | null; // evaluateSchedules re-locks past this
  linkedChecklistId: string | null;
}

/* ──────────────────────── messages/{messageId} ──────────────────── */

export type MessageFrom = 'otto-device' | ParentId | 'system';
export type MessageType = 'call_request' | 'text' | 'system' | 'emergency';
export type RecipientStatus = 'accepted' | 'failed' | 'unknown' | 'pending';
export type RecipientStatuses = Partial<Record<ParentId, RecipientStatus>>;
export type MailDeliveryStatus = RecipientStatus | 'partial';

export interface Message {
  from: MessageFrom;
  fromAny?: ParentId[]; // from an address several parents share: any of them may have written it
  to: NotifyTarget | null;   // set for kid-initiated call_request / emergency
  type: MessageType;
  channel: MessageChannel;
  urgency: Urgency | null;
  method: ContactMethod | null; // chat / facechat / email (kid-initiated)
  body: string;
  createdAt: Timestamp;
  deliveredAt: Timestamp | null; // outbound: every intended parent was accepted by SMTP
  ackedAt: Timestamp | null;
  ackedBy: ParentId | null;
  conversationId?: string;
  emailMessageId?: string | null;
  inReplyTo?: string | null;
  participants?: ParentId[];
  deliveryStatus?: MailDeliveryStatus;
  recipientStatuses?: RecipientStatuses;
}

/* ────────────── chatSessions/{sessionId}/turns/{turnId} ──────────── */

export type ChatRole = 'user' | 'assistant' | 'system';

export interface ChatTurn {
  role: ChatRole;
  content: string;
  createdAt: Timestamp;
  flagged: boolean;
}

/* ──────────────────── deviceState/kiosk (singleton) ─────────────── */

export interface DeviceState {
  lastHeartbeat: Timestamp;
  appVersion: string;
  chromiumVersion: string;
  ip: string;
  uptime: number;  // seconds
  online: boolean; // derived server-side from heartbeat age
}

/* ─────────── routine/current — the weekly phase plan (Otto's core) ─────────── */

export type { PhaseKind, PhaseTask } from '../../../schedule';
import type { PhaseKind, PhaseTask } from '../../../schedule';

/**
 * A timed block of the day — Otto's core unit. `kind` is semantic (the kiosk maps
 * it to an accent color); `start`/`end` are local "HH:mm" in the routine's tz.
 *
 * Otto is a PHASE-TRANSITION GUIDANCE tool, not a checklist. Two roles a phase plays:
 *
 *  1. A phase you're IN (school, homework, dinner, free) — the kiosk shows its
 *     `detail` PROSE ("Math, English, 20 min reading"). No checkboxes on the tile.
 *
 *  2. An EVENT you have to PREP and TRAVEL to (soccer game/practice, the morning
 *     departure). Give it `prepBuffer` and/or `travelBuffer` and Otto derives two
 *     lead-time milestones from `start`, firing a bright full-screen alarm at each:
 *       • get-ready = start − prepBuffer − travelBuffer  → "Time to get ready" + the
 *                     `tasks` checklist (the ONLY place the checklist appears).
 *       • go        = start − travelBuffer               → "Time to go — bring your stuff".
 *     Example: a game at {start:"10:00", prepBuffer:15, travelBuffer:15}
 *              → get-ready 09:30, go 09:45, kickoff 10:00.
 *     After the `go` milestone there are NO checkboxes and NO celebration — the
 *     child is on the way / in the event, not prepping.
 */
export interface Phase {
  /** Stable id, unique within the day. Overrides patch the template by matching this. */
  id: string;
  /** Short human label shown big on the tile / timeline, e.g. "Soccer game". */
  label: string;
  /** Semantic category → the kiosk's accent color. Not stored as a color. */
  kind: PhaseKind;
  /** Local "HH:mm" the phase (or, for an event, the event itself) begins. */
  start: string;
  /**
   * Local "HH:mm" the phase ends. **Required for any real event/activity** — an
   * event never runs into the next: once `end` passes, the kiosk reverts to explicit
   * "Free time" until the next phase starts (e.g. soccer 14:00–16:00 then nothing
   * until dinner 18:00 ⇒ free 16:00–18:00). Omit ONLY for an open-ended "chill" phase
   * (Free time itself, or the last wind-down block), which just runs until whatever's next.
   */
  end?: string;

  /**
   * Prose shown in the guidance tile WHILE this phase is current — the "what to
   * actually do" for a phase you're in. NOT a checklist. Keep it a glanceable line,
   * e.g. "Math, English, 20 min reading" or "Warm up, then scrimmage". Optional.
   */
  detail?: string;

  /**
   * Minutes of get-ready runway before travel (an EVENT you prep for). Combined with
   * `travelBuffer` it sets the get-ready milestone (start − prepBuffer − travelBuffer).
   * Omit (or 0) for a phase that needs no runway.
   */
  prepBuffer?: number;
  /**
   * Minutes of travel before `start`. Sets the "time to go" milestone (start −
   * travelBuffer). Omit (or 0) for something that happens right here (no commute).
   */
  travelBuffer?: number;

  /**
   * The get-ready checklist — the stuff to gather/do before an event. Shown ONLY in
   * the get-ready alarm (never on the tile). The tile instead shows a one-line prose
   * summary (see `prep`; if `prep` is omitted it's derived from these labels).
   */
  tasks?: PhaseTask[];
  /**
   * Optional prose "bring" line for the tile + the go alarm, e.g.
   * "shirt · shin guards · cleats · ball · water". If omitted, the kiosk derives it
   * from `tasks`. Use this when the reminder text should differ from the checklist.
   */
  prep?: string;

  /**
   * true → a BLOCKING "is it done?" lock at `start` (homework), instead of a flashy
   * ack. Otto shows a calm hold until the kid confirms.
   */
  confirm?: boolean;

  /**
   * true → the child may mark this phase "already did it" from the tile, which drops it
   * and re-compacts the day (the "already showered" affordance). Decided SERVER-SIDE
   * by the v2 resolver (kid-satisfiable, and not a checklist/confirm block) so the
   * kiosk holds no policy (prime directive #1). Absent on walls (school, soccer) and
   * on v1 routine phases.
   */
  selfDone?: boolean;

  /**
   * true → a once-weekly class with a MAKEUP day: the kiosk shows a "skip → makeup"
   * action that calls the `scheduleMakeup` callable to relocate it. Set SERVER-SIDE by the v2
   * resolver from the fixture's `makeup` config.
   */
  canMakeup?: boolean;

  /**
   * true → a HARD WALL: a real-world event at a fixed clock time (school, soccer, an
   * appointment) that just *happens*. Set SERVER-SIDE by the v2 resolver for every wall.
   * Hard walls never become "waiting", can't be marked done from the kiosk, and are the
   * ONLY thing that closes an open soft goal (recording its outcome). Absent on soft
   * blocks and on v1 routine phases.
   */
  hard?: boolean;

  /**
   * true → a soft GOAL that PERSISTS as "⏳ waiting" past its window until the child completes
   * it (get-ready, homework, shower, dinner, reading, wind-down) — the state-not-clock core.
   * Set SERVER-SIDE (a checklist, a confirm-lock, or a movable block); fixed ambient beats
   * (wake up, breakfast) are NOT goals and pass quietly. Absent on walls / v1 phases.
   */
  goal?: boolean;

  /**
   * @deprecated Legacy single lead time (minutes before start to nudge). Superseded
   * by prepBuffer/travelBuffer for events. Still honored for a soft heads-up on a
   * plain phase until routine docs are re-seeded; the PWA editor should write
   * prepBuffer/travelBuffer instead.
   */
  leadMinutes?: number;
}

/**
 * A per-date patch on top of the weekly template, so week-to-week variation
 * (practice moved to Thursday, a 6pm game instead of 10am, a day off) never
 * touches the recurring `week`. Keyed "YYYY-MM-DD" in `RoutineWeek.overrides`.
 *
 * Resolution for a date = start from `week[dayOfWeek]`, then:
 *   • drop any phase whose id is in `remove`
 *   • apply each `upsert` phase (replaces the same-id template phase, or is added)
 *   • if `replaceDay` is true, ignore the template entirely and use `upsert` as the
 *     whole day (for a wholly atypical day — holiday, travel, sick day).
 * Then sort by `start`. (See kiosk `resolveDayPhases`.)
 */
export interface DayOverride {
  /** Phases to add or replace for this date (matched to the template by `id`). */
  upsert?: Phase[];
  /** Template phase ids to drop for this date (e.g. "no practice this week"). */
  remove?: string[];
  /** true → use `upsert` as the ENTIRE day, ignoring the weekly template. */
  replaceDay?: boolean;
}

/** routine/current — the weekly template plus optional per-date overrides. */
export interface RoutineWeek {
  tz: string; // IANA tz for the local "HH:mm" times
  /** Recurring template: phases keyed by weekday ("0"=Sun … "6"=Sat). */
  week: Record<string, Phase[]>;
  /** Per-date patches keyed "YYYY-MM-DD" (local tz). Optional. */
  overrides?: Record<string, DayOverride>;
  updatedAt: Timestamp;
}

/** notes/{noteId} — the child's own notes to Otto (written via the addNote callable). */
export interface Note {
  body: string;
  author: 'kid';
  createdAt: Timestamp;
}

/**
 * nudges/{nudgeId} — a contextual encouragement shown in the guidance tile's quiet
 * moments (school departure, free time). From a parent or Otto (LLM). Parents
 * write through Life; Otto writes LLM-generated ones; the device reads.
 * `context` selects the tile state it appears in; `date` (optional) pins it to a day.
 */
export interface NudgeDoc {
  context: 'school' | 'free' | (string & {});
  from: ParentId | 'otto';
  text: string;
  cta?: string; // optional call-to-action (free time → "Try a brain teaser")
  date?: string; // "YYYY-MM-DD" → that day only; omitted → evergreen
  createdAt: Timestamp;
  createdBy?: string; // audit: who wrote it
}

/* ─────────────── dayState/{YYYY-MM-DD} — Schedule v2 runtime HIL ─────────────── */

/**
 * Per-date runtime signals that steer TODAY's v2 compile — "already showered",
 * an ambiguity flip (dinner before/after practice). Mirrors the
 * resolver's `DayState` (agents/otto/schedule.d.ts) plus a write timestamp. Written ONLY via
 * the markDone / setChoice callables (device is read-only in rules); the kiosk reads
 * today's doc and passes done/choices into compileDay for instant reflow.
 */
export interface DayStateDoc {
  date: string; // "YYYY-MM-DD", local to the routine tz (also the doc id)
  done: string[]; // block ids marked complete early → dropped + re-compacted
  choices: Record<string, 'before' | 'after'>; // ambiguity flips, keyed "<fixtureId>~<with>"
  skipped?: string[]; // block ids explicitly skipped → dropped + re-compacted (recorded distinct from done)
  held?: boolean; // the "bathroom button" pause — Otto stops nagging / advancing until resumed
  heldBlockId?: string; // the block active when paused → the paused screen offers a one-tap "done" on return
  tokens?: number; // reward-economy balance earned today (feeds the later-bedtime bank; see Baseline.tokenPolicy)
  updatedAt: Timestamp;
}

/* ─────────────── callable payloads (device → cloud) ─────────────── */

export interface CompleteItemInput {
  checklistId: string;
  itemId: string;
}

export interface RequestGateUnlockInput {
  gateId: string;
}

export interface NotifyParentsInput {
  operationId: string;
  to: NotifyTarget;
  people?: ParentId[]; // with 'both': only these, when that isn't every parent
  urgency: Urgency;
  method?: ContactMethod;
  body?: string;
  replyToMessageId?: string; // stored message document ID
  conversationId?: string; // optional assertion against the stored reply's conversation
}

export interface ChatWithOttoInput {
  sessionId: string;
  text: string;
}

export interface HeartbeatInput {
  appVersion: string;
  uptime: number;
  chromiumVersion?: string;
}

export interface AddNoteInput {
  body: string;
  operationId: string;
}

/** Device marks a v2 block done early ("already showered") or un-marks a mistap. */
export interface MarkDoneInput {
  date: string; // "YYYY-MM-DD" (the day being compiled)
  blockId: string; // the Phase/Block id to drop
  done: boolean; // true = mark done, false = undo
}

/** Device flips an ambiguous ordering for today (dinner before/after practice). */
export interface SetChoiceInput {
  date: string; // "YYYY-MM-DD"
  key: string; // "<fixtureId>~<with>", e.g. "soccer-practice~dinner"
  value: 'before' | 'after' | null; // null clears the flip → back to the default
}

/** Device skips a soft block for today ("not doing homework") or undoes the skip. */
export interface SkipBlockInput {
  date: string; // "YYYY-MM-DD"
  blockId: string; // the Phase/Block id to skip (drops + re-compacts, recorded as skipped)
  skip: boolean; // true = skip, false = undo
}

/** Device toggles the global "bathroom button" pause for today. */
export interface SetHoldInput {
  date: string; // "YYYY-MM-DD"
  held: boolean; // true = pause (stop alarms / advancing), false = resume
  blockId?: string; // the task active at pause → the paused screen can resolve it in one tap on return
}

/** Award (or spend, when negative) reward-economy tokens for today → the bedtime bank. */
export interface AwardTokensInput {
  date: string; // "YYYY-MM-DD"
  amount: number; // tokens to add (negative to deduct)
  reason?: string; // audit note ("goal-on-time", "lesson-correct", …)
}

/* ──────────────────────── path constants ────────────────────────── */

/** Firestore collection names — single source of truth for paths. */
export const COLLECTIONS = {
  appConfig: 'appConfig',
  routine: 'routine',
  checklists: 'checklists',
  checklistRuns: 'checklistRuns',
  reminders: 'reminders',
  gates: 'gates',
  messages: 'messages',
  mailOperations: 'mailOperations',
  notes: 'notes',
  nudges: 'nudges',
  chatSessions: 'chatSessions',
  deviceState: 'deviceState',
  agentFailures: 'agentFailures',
  roomLights: 'roomLights',
  roomLightOperations: 'roomLightOperations',
  alarm: 'alarm',
  alarmOperations: 'alarmOperations',
  alarmTestSessions: 'alarmTestSessions',
  scheduleV2: 'scheduleV2',
  dayState: 'dayState',
  judgeJobs: 'judge_jobs',
  judgeImages: 'judge_images',
  badges: 'badges',
  riddles: 'riddles',
  riddleLog: 'riddleLog',
  riddleOperations: 'riddleOperations',
  scheduledJobs: 'scheduledJobs',
} as const;

/** Singleton document ids. */
export const SINGLETON_IDS = {
  appConfig: 'kiosk',
  deviceState: 'kiosk',
  routine: 'current',
} as const;

/** The Firebase Auth custom claim that marks the kiosk device (firestore.rules). */
export const DEVICE_CLAIM = { key: 'device', value: 'otto-kiosk' } as const;
