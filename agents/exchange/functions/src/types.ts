// Re-export all shared types inline (avoids workspace resolution issues during Firebase deployment).
// When the SDK is published, replace this with: import type { ... } from '@rupert/swarm-sdk';

export type TrustLevel = 1 | 2 | 3;

export type AccessScope =
  | 'state:read'
  | 'state:write'
  | 'commands:write'
  | 'signals:read'
  | 'config:read'
  | 'config:write';

export type CommandType =
  | 'PYTHON_REQUEST'
  | 'BIGQUERY_QUERY'
  | 'WORK_WEEK_UPDATE'
  | 'LEAD_NOTIFY'
  | 'STATE_OVERRIDE'
  | 'SCHEDULING_REQUEST'       // RupertLife → PM: find available slots
  | 'SCHEDULING_OPTIONS'       // PM → RupertLife: here are available slots
  | 'BOOKING_CONFIRM'          // RupertLife → PM: book this specific slot
  | 'BOOKING_CONFIRMED'        // PM → RupertLife: meeting booked successfully
  | 'CLARIFICATION_NEEDED'     // PM → RupertLife: missing required info
  | 'TICKET_CREATE'            // RupertLife → PM: create a ClickUp ticket
  | 'TICKET_CREATED'           // PM → RupertLife: ticket created successfully
  | 'AGENT_ALERT'              // any agent → Life: urgent attention needed (Stage 1.5)
  | 'AGENT_STATUS_SUMMARY'     // any agent → Life: periodic heartbeat + activity rollup (Stage 1.5)
  | 'VOICE_PROPOSAL'           // PM → Life: propose edits to a voice definition (Stage 2 HIL training)
  | 'VOICE_UPDATED'            // Life → PM: a voice/narrative republished to the skills bucket; PM reloads it
  // The SE is the only channel between agents:
  | 'DEVSWARM_OPS'             // Life → RupertDev: bring up / tear down / report (replies with the outcome)
  | 'DEVSWARM_STATUS'          // RupertDev → Life: the cluster's status at the end of every ops run
  | 'DEVSWARM_DRIVE_EVENT'     // RupertDev → Life: a drive's milestones (started, PR opened, finished, failed…)
  | 'DEVSWARM_OUTCOME'         // Life → RupertDev: something went wrong after a drive (QA failed, reverted, PR closed or changes requested), with evidence
  | 'DEVSWARM_LESSON_PROPOSED' // RupertDev → Life: a lesson drafted from an outcome, for the operator to approve
  | 'DEVSWARM_LESSON_DECISION' // Life → RupertDev: the operator's decision on a lesson (approve, edit, reject, retire)
  | 'DEVSWARM_AUDIT_REQUEST'   // Life → RupertDev: a merged change has run in production; QA audits it against its record and the lens
  | 'DEVSWARM_AUDIT_FINDING'   // RupertDev → Life: QA's audit findings, for Rupert to propose the repair
  | 'DEVSWARM_PLAN_REQUEST'    // Life → RupertDev: Rupert hands the Director a bug: the operator's words and the draft record
  | 'DEVSWARM_PLAN_UPDATE'     // RupertDev → Life: the Director's questions, the sealed plan, its tier, QA's findings, drive milestones
  | 'DEVSWARM_PLAN_DECISION'   // Life → RupertDev: operator approved this sealed plan (the record is on main), run it
  | 'DEVSWARM_LENS_REQUEST'    // Life → RupertDev: operator's lens question for QA, or his decision on a lens run QA proposed
  | 'DEVSWARM_LENS_REPORT'     // RupertDev → Life: QA's reading of the lens, the runs it proposes, and each approved run's result
  | 'DEVSWARM_FLOW_TO_DIRECTOR'   // Life → RupertDev: the rebuilt flow's messages to the Director (devSwarm flow/src/contract/messages.ts)
  | 'DEVSWARM_FLOW_FROM_DIRECTOR' // RupertDev → Life: the Director's messages back (questions, the sprint, progress, halts, the PR)
  | 'CLICKUP_QUERY'            // Life → PM: a ClickUp query for chat (replies with the result)
  | 'WORK_ALERTS_QUERY'        // Life → PM: PM's unresolved work alerts (replies with them)
  | 'OPERATOR_ALERT'           // any agent → Life: an operator alert for Life's brain queue (the dispatcher decides digest vs push)
  | 'OTTO_ADMIN'               // Life → Otto: one admin operation on the kiosk (replies with its result)
  | 'HOME_QUERY'               // Life → Home: a question about the household's groceries or recipes for chat (replies with the answer)
  | 'SEALED_READY';            // the exchange → an item's recipient: a sealed item is waiting (sealed/exchange.ts; never posted by an agent)

export type CommandStatus = 'pending' | 'processing' | 'done' | 'dead';

export interface AgentRegistration {
  agentId: string;
  name: string;
  trustLevel: TrustLevel;
  accessScopes: AccessScope[];
  lastHeartbeat: string;
  apiKeyHash: string;
  /** Key rotation (keys.ts): the key this one replaced, valid until previousKeyValidUntil. */
  previousKeyHash?: string | null;
  previousKeyValidUntil?: string | null;
  /** A minted key (and webhook secret) the agent has not confirmed yet; never accepted for requests. */
  pendingKeyHash?: string | null;
  pendingWebhookSecret?: string | null;
  pendingSince?: string | null;
  keyRotatedAt?: string;
  webhookUrl?: string;
  webhookSecret?: string;  // Sent as x-webhook-secret header — stored in Firestore, never exposed via API
}

/** What a request/response type's target returned: `200 { ok: true, reply }` (stored on the command, capped). */
export const MAX_REPLY_BYTES = 64 * 1024;

export interface WorkWeekPayload {
  weekOf: string;
  calendarFill: number;
  ticketCreationRate: number;
  ticketCompletionRate: number;
  emailVolume: number;
  transcriptActivity: number;
  busynessScore: number;
  forecastNote?: string;
}

export interface LeadPayload {
  leadId: string;
  sourceUrl: string;
  contactName?: string;
  contactEmail?: string;
  relevanceScore: number;
  urgencyWeight: number;
  chatLink: string;
  summary: string;
}

export interface SchedulingRequestPayload {
  requestId:       string;   // correlation ID for the full flow (generated by RupertLife)
  attendeeEmail:   string;
  attendeeName?:   string;
  durationMinutes: number;
  windowStart:     string;   // ISO date "YYYY-MM-DD"
  windowEnd:       string;   // ISO date "YYYY-MM-DD"
  context?:        string;   // meeting purpose / notes
}

export interface SchedulingOptionsPayload {
  requestId: string;
  /** PM proposal deadline; absent only on legacy senders. */
  expiresAtMs?: number;
  slots: Array<{
    slotId:   string;        // stable ID PM assigns; passed back in BOOKING_CONFIRM
    start:    string;        // ISO datetime UTC
    end:      string;
    label:    string;        // human-readable e.g. "Tuesday May 13 · 2:00–2:30 PM ET"
    score:    number;        // 0.0–1.0 from PM's scorer
  }>;
}

export interface BookingConfirmPayload {
  requestId:       string;
  slotId:          string;   // from the chosen slot in SCHEDULING_OPTIONS
  slotStart:       string;   // ISO datetime UTC
  slotEnd:         string;
  attendeeEmail:   string;
  attendeeName?:   string;
  durationMinutes: number;
  context?:        string;
}

export interface BookingConfirmedPayload {
  requestId:     string;
  bookedStart:   string;   // ISO datetime UTC of booked event
  bookedEnd:     string;
  eventId:       string;   // Google Calendar event ID
  attendeeEmail: string;
}

export interface ClarificationNeededPayload {
  requestId: string;
  field:     string;   // e.g. "attendeeEmail"
  question:  string;   // e.g. "What is the attendee's email address?"
}

export interface TicketCreatePayload {
  requestId:    string;   // correlation ID — echoed in TICKET_CREATED
  title:        string;
  description?: string;
  listKey?:     string;   // ClickUp list key; PM uses first list if omitted
  priority?:    number;   // 1=urgent 2=high 3=normal 4=low
  tags?:        string[];
}

export interface TicketCreatedPayload {
  requestId: string;
  taskId:    string;
  taskUrl:   string;
  title:     string;
}

// Agent → Life: urgent attention needed. Routes to rupert-life via Exchange.
// Reliability contract: emitter retries with exponential backoff; Life gap-detects on sequenceNumber.
export interface AgentAlertPayload {
  sourceAgent:    string;   // 'rupert_pm' | 'rupert_home' | etc.
  sequenceNumber: number;   // per-source monotonic — Life uses this for gap detection
  alertCategory:  'urgent_escalation' | 'quality_failure_critical' | 'drift_detected'
                  | 'budget_warning' | 'auto_action_pattern_concern' | 'unhandled_event' | 'other';
  severity:       'high' | 'critical';
  summary:        string;   // human-readable, ≤200 chars
  detailsUrl?:    string;   // deep-link to source agent's dashboard
  sourceContext: {
    correlationId?: string;
    entityId?:      string;
    entityType?:    string;
  };
  generatedAt:    string;   // ISO timestamp
  expiresAt?:     string;   // ISO timestamp; Life auto-dismisses after this time if unacknowledged
}

// Agent → Life: periodic heartbeat + activity rollup. Emitted on a 15-min cadence.
// Life watchdog fires a meta-alert if >30 min silence from any registered agent.
export interface AgentStatusSummaryPayload {
  sourceAgent:                 string;
  sequenceNumber:              number;
  periodStart:                 string;   // ISO timestamp — start of the trailing window
  periodEnd:                   string;   // ISO timestamp — end of the trailing window
  health:                      'green' | 'yellow' | 'red';
  healthReason?:               string;   // required when health is yellow or red
  autoActionsCount:            number;
  pendingItemsCount:           number;
  recentEscalationCandidates:  number;
  recentQualityFailures:       number;
  evalStatus?: {
    surfacesInDailyWindow:     number;
    mostRecentBaselineDriftPp: number;
    lastEvalRunAt:             string;   // ISO timestamp
  };
  budgetBurnPct:               number;   // 0–100: % of monthly budget consumed
  generatedAt:                 string;   // ISO timestamp
}

// ─── Stage 2: Voice Proposal / Updated (payload interfaces) ─────────────────

/** PM → Life: propose a set of diffs to a voice definition, originating from HIL training feedback. */
export interface VoiceProposalPayload {
  proposalId:    string;   // unique ID for idempotency
  voiceId:       'operator_personal' | 'operator_professional';
  proposedBy:    string;   // agentId of the proposing agent
  sourceFeedback: {
    feedbackCount: number;        // number of training ratings that drove this proposal
    windowStart:   string;        // ISO timestamp — start of training window
    windowEnd:     string;        // ISO timestamp — end of training window
  };
  diffs: Array<{
    field:       string;   // dot-notation path into the Voice doc (e.g. "lenses.whenConfirming")
    currentValue: unknown;
    proposedValue: unknown;
    rationale:   string;   // ≤200 chars — why this change is proposed
  }>;
  generatedAt: string;   // ISO timestamp
}

/** Life → consumers: a voice definition was modified and republished to the skills bucket. */
export interface VoiceUpdatedPayload {
  voiceId:       'operator_personal' | 'operator_professional';
  version:       number;   // new version number after republish
  changedFields: string[]; // dot-notation paths that changed
  publishedAt:   string;   // ISO timestamp
  skillsBucketPath: string; // e.g. "gs://your-skills-bucket/voices/operator_professional.md"
}

export type CommandPayload =
  | { requestId: string; scriptId:string; inputs:Record<string,unknown> }
  | { requestId: string; question: string }
  | WorkWeekPayload
  | LeadPayload
  | SchedulingRequestPayload
  | SchedulingOptionsPayload
  | BookingConfirmPayload
  | BookingConfirmedPayload
  | ClarificationNeededPayload
  | TicketCreatePayload
  | TicketCreatedPayload
  | AgentAlertPayload
  | AgentStatusSummaryPayload
  | VoiceProposalPayload
  | VoiceUpdatedPayload
  | Record<string, unknown>;

export interface Command {
  commandId: string;
  idempotencyKey: string;
  agentId: string;
  type: CommandType;
  payload: CommandPayload;
  status: CommandStatus;
  runMode: 'production' | 'test' | 'eval' | 'replay';
  createdAt: string;
  processedAt?: string;
  errorReason?: string;
  /** The target's reply, for request/response types (see MAX_REPLY_BYTES). */
  reply?: unknown;
}

export interface WorkWeekState extends WorkWeekPayload {
  updatedAt: string;
  agentId: string;
  dataFreshMinutes?: number;   // computed: minutes since last update
}

export interface SystemState {
  workWeek?: WorkWeekState;
  version: number;
  updatedAt: string;
}

export interface Signal {
  signalId: string;
  sourceCommandId: string;
  agentId: string;
  type: CommandType;
  snrScore: number;
  thresholdAtTime: number;
  passed: boolean;
  payload: LeadPayload;
  createdAt: string;
  expiresAt: string;
  notified: boolean;
}

export interface GatekeeperConfig {
  interruptThreshold: number;
  enabled: boolean;
  updatedAt: string;
}

export interface RegisterAgentRequest {
  agentId: string;
  name: string;
  trustLevel: TrustLevel;
  accessScopes: AccessScope[];
  apiKey: string;
  webhookUrl?: string;
}
