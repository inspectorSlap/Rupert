/**
 * Kiosk-side view types. Otto is a phase controller / planner, not a checklist:
 * the day is a sequence of Phases, each with a start time, optional tasks, and a
 * lead-time alert.
 */
export type Mood = 'day' | 'night';

/** One of the settings' parents: 'dad' and 'mom' unless the family says otherwise (lib/parents.ts). */
export type ParentId = string;
/** One parent, or 'both' for all of them, however many there are. */
export type NotifyTarget = ParentId | 'both';
export type RecipientDelivery = 'accepted' | 'failed' | 'unknown' | 'pending';
export type MailDeliveryStatus = RecipientDelivery | 'partial';

export type NavKey = 'home' | 'week' | 'messages' | 'notes' | 'room' | 'skins' | 'learn' | 'settings';

export type { PhaseKind, PhaseTask } from '../../schedule';
import type { PhaseKind, PhaseTask } from '../../schedule';

/**
 * A timed block of the day — Otto's core unit. Mirrors the cloud schema
 * (functions/src/lib/types.ts Phase), plus the client-derived `accent`.
 *
 * Otto is a PHASE-TRANSITION GUIDANCE tool, not a checklist:
 *  • a phase you're IN shows `detail` PROSE on the tile (no checkboxes);
 *  • an EVENT with `prepBuffer`/`travelBuffer` derives two lead-time alarms —
 *    get-ready = start − prep − travel (fires the `tasks` checklist), and
 *    go = start − travel ("time to go, bring your stuff"). After `go`: no
 *    checkboxes, no celebration.
 */
export interface Phase {
  id: string;
  label: string;
  kind: PhaseKind;
  start: string; // "HH:mm" local
  end?: string; // "HH:mm" local — REQUIRED for real events (they revert to free time after end); omit only for open-ended "chill" phases (free/bed)
  accent: string; // a CSS color (e.g. "var(--amber)"), derived from `kind`
  detail?: string; // prose shown while current (NOT a checklist)
  prepBuffer?: number; // minutes of get-ready runway before travel
  travelBuffer?: number; // minutes of travel before start
  tasks?: PhaseTask[]; // get-ready checklist — shown ONLY in the get-ready alarm
  prep?: string; // prose "bring" line for the tile/go-alarm; derived from tasks if omitted
  confirm?: boolean; // true → blocking "is it done?" lock instead of a flashy ack
  selfDone?: boolean; // true → the child can mark it "already did it" (drops + re-compacts); set by the v2 resolver
  canMakeup?: boolean; // true → a once-weekly class with a makeup day: kiosk offers "skip → makeup"
  hard?: boolean; // true → a HARD WALL (school, soccer, appointment): happens at its time, closes open goals, never "waits"; set by the v2 resolver
  goal?: boolean; // true → a soft GOAL that persists as "⏳ waiting" past its window until done (get-ready, homework, shower…); set by the v2 resolver
  /** @deprecated superseded by prepBuffer/travelBuffer; kept for un-migrated docs. */
  leadMinutes?: number;
}

/** A per-date patch on the weekly template (see cloud `DayOverride`). */
export interface DayOverride {
  upsert?: Phase[]; // add/replace phases for this date (matched by id)
  remove?: string[]; // template phase ids to drop for this date
  replaceDay?: boolean; // true → use `upsert` as the whole day
}

export type MessageWho = 'you' | ParentId;
export type MessageChannel = 'chat' | 'email' | 'facechat';

export interface Message {
  id: string;
  who: MessageWho; // 'you' = the child's own outbound
  whoAny?: ParentId[]; // from an address these parents share, so any of them may have written it
  body: string;
  channel: MessageChannel | null; // just a note — chat/email share one card
  when: Date;
  conversationId: string; // messages that reply to each other share this
  emailMessageId?: string;
  to?: NotifyTarget;
  participants?: ParentId[];
  deliveryStatus?: MailDeliveryStatus;
  recipientStatuses?: Partial<Record<ParentId, RecipientDelivery>>;
}

/** Reply context so a reply continues its thread instead of starting a new one. */
export interface ReplyContext {
  conversationId: string;
  replyToMessageId: string;
}

export interface SendParentMail {
  operationId: string;
  to: NotifyTarget;
  people?: readonly ParentId[]; // with 'both': only these, when that isn't every parent
  urgency: 'normal';
  method: MessageChannel;
  body: string;
  conversationId?: string;
  replyToMessageId?: string;
}

export interface ParentMailReceipt {
  messageId: string;
  delivered: boolean;
  status: MailDeliveryStatus;
  recipients: Partial<Record<ParentId, RecipientDelivery>>;
}

export interface Note {
  id: string;
  body: string;
  at: string; // "HH:mm"
}

/**
 * A contextual encouragement shown in the guidance tile's quiet moments — heading out to
 * school, or during free time. From a parent or Otto (LLM-generated). Not a
 * conversation (that's `Message`); a single supportive line tied to a moment.
 */
export interface Nudge {
  id: string;
  context: 'school' | 'free' | (string & {}); // which tile state it shows in
  from: ParentId | 'otto';
  text: string;
  cta?: string; // optional prompt to do something (free time → "Try a brain teaser")
  date?: string; // "YYYY-MM-DD" → shows only that day; omitted → evergreen
}
