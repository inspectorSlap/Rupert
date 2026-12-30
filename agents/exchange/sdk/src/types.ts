// ─── Trust & Access ────────────────────────────────────────────────────────

export type TrustLevel = 1 | 2 | 3;
// 1 = Owner (RupertLife) — full R/W, kill switch, state overrides
// 2 = Peer  (RupertPM, RupertPR, internal Ruperts) — R/W on specific nodes
// 3 = Guest (external/third-party Ruperts) — read public state, write to inbound queue only

export type AccessScope =
  | 'state:read'
  | 'state:write'
  | 'commands:write'
  | 'signals:read'
  | 'config:read'
  | 'config:write';

// ─── Command Types ──────────────────────────────────────────────────────────

export type CommandType =
  | 'PYTHON_REQUEST'
  | 'BIGQUERY_QUERY'
  | 'WORK_WEEK_UPDATE'         // RupertPM → exchange: work calendar + busyness
  | 'LEAD_NOTIFY'              // RupertPR → exchange: high-value lead alert
  | 'STATE_OVERRIDE'           // RupertLife (Owner only): force-write system state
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
  | 'VOICE_UPDATED'            // Life → consumers: voice republished to skills bucket (Stage 2)
  | 'HOME_QUERY';              // Life → Home: a question about the household's groceries or recipes (replies with the answer)

// ─── Agent Registry ─────────────────────────────────────────────────────────

export interface AgentRegistration {
  agentId: string;
  name: string;
  trustLevel: TrustLevel;
  accessScopes: AccessScope[];
  lastHeartbeat: string;     // ISO timestamp — use for freshness checks
  apiKeyHash: string;        // SHA-256 of the agent's API key
  webhookUrl?: string;       // Called by gatekeeper when a signal passes
  webhookSecret?: string;    // Sent as x-webhook-secret header — never exposed via API responses
}

// ─── Command Payloads ────────────────────────────────────────────────────────

export interface WorkWeekPayload {
  weekOf: string;                // ISO date of Monday (YYYY-MM-DD)
  calendarFill: number;          // 0–1: fraction of work hours blocked
  ticketCreationRate: number;    // tickets created this week
  ticketCompletionRate: number;  // tickets completed this week
  emailVolume: number;           // emails processed this week
  transcriptActivity: number;   // meeting transcripts processed
  busynessScore: number;         // 0–100 composite (computed by RupertPM)
  forecastNote?: string;         // optional qualitative note
}

export interface LeadPayload {
  leadId: string;
  sourceUrl: string;
  contactName?: string;
  contactEmail?: string;
  relevanceScore: number;   // 0–1: how relevant this lead is
  urgencyWeight: number;    // 0–1: how time-sensitive
  chatLink: string;         // direct link to open live chat with this lead
  summary: string;          // RupertPR's brief on why this lead matters
}

export interface SchedulingRequestPayload {
  requestId:       string;
  attendeeEmail:   string;
  attendeeName?:   string;
  durationMinutes: number;
  windowStart:     string;   // ISO date "YYYY-MM-DD"
  windowEnd:       string;
  context?:        string;
}

export interface SchedulingOptionsPayload {
  requestId: string;
  slots: Array<{
    slotId:   string;
    start:    string;        // ISO datetime UTC
    end:      string;
    label:    string;        // e.g. "Tuesday May 13 · 2:00–2:30 PM ET"
    score:    number;        // 0.0–1.0
  }>;
}

export interface BookingConfirmPayload {
  requestId:       string;
  slotId:          string;
  slotStart:       string;
  slotEnd:         string;
  attendeeEmail:   string;
  attendeeName?:   string;
  durationMinutes: number;
  context?:        string;
}

export interface BookingConfirmedPayload {
  requestId:     string;
  bookedStart:   string;
  bookedEnd:     string;
  eventId:       string;   // Google Calendar event ID
  attendeeEmail: string;
}

export interface ClarificationNeededPayload {
  requestId: string;
  field:     string;
  question:  string;
}

export interface TicketCreatePayload {
  requestId:    string;
  title:        string;
  description?: string;
  listKey?:     string;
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
                  | 'budget_warning' | 'auto_action_pattern_concern' | 'other';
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

// ─── Stage 2: Voice Proposal / Updated (payload interfaces) ─────────────────

/** PM → Life: propose a set of diffs to a voice definition, originating from HIL training feedback. */
export interface VoiceProposalPayload {
  proposalId:    string;
  voiceId:       'operator_personal' | 'operator_professional';
  proposedBy:    string;
  sourceFeedback: {
    feedbackCount: number;
    windowStart:   string;
    windowEnd:     string;
  };
  diffs: Array<{
    field:         string;
    currentValue:  unknown;
    proposedValue: unknown;
    rationale:     string;
  }>;
  generatedAt: string;
}

/** Life → consumers: a voice definition was modified and republished to the skills bucket. */
export interface VoiceUpdatedPayload {
  voiceId:          'operator_personal' | 'operator_professional';
  version:          number;
  changedFields:    string[];
  publishedAt:      string;
  skillsBucketPath: string;
}

// ─── Command Envelope ────────────────────────────────────────────────────────

export type CommandStatus = 'pending' | 'processing' | 'done' | 'dead';

export interface Command {
  commandId: string;
  idempotencyKey: string;    // Deduplication key — same key from same agent = no-op
  agentId: string;
  type: CommandType;
  payload: CommandPayload;
  status: CommandStatus;
  runMode: 'production' | 'test' | 'eval' | 'replay';
  createdAt: string;         // ISO timestamp
  processedAt?: string;
  errorReason?: string;
}

// ─── System State (coordinator-maintained, single source of truth) ───────────

export interface WorkWeekState extends WorkWeekPayload {
  updatedAt: string;
  agentId: string;
  dataFreshMinutes?: number;  // computed field: minutes since last update
}

export interface SystemState {
  workWeek?: WorkWeekState;
  version: number;            // increments on every coordinator write
  updatedAt: string;
}

// ─── Signals (gatekeeper-evaluated lead alerts) ──────────────────────────────

export interface Signal {
  signalId: string;
  sourceCommandId: string;
  agentId: string;
  type: CommandType;
  // SNR = urgencyWeight × relevanceScore. Must exceed interruptThreshold to pass.
  snrScore: number;
  thresholdAtTime: number;
  passed: boolean;
  payload: LeadPayload;
  createdAt: string;
  expiresAt: string;         // signals expire after 48h (leads go stale)
  notified: boolean;         // true once webhook was successfully called
}

// ─── Gatekeeper Config (stored at /config/gatekeeper, tunable from dashboard) ─

export interface GatekeeperConfig {
  interruptThreshold: number;   // default 0.35 — tune up to reduce noise
  enabled: boolean;
  updatedAt: string;
}

// ─── Dead Letter ──────────────────────────────────────────────────────────────

export interface DeadLetter {
  commandId: string;
  agentId: string;
  type: CommandType;
  reason: string;
  payload: unknown;
  createdAt: string;
}

// ─── HTTP Request / Response Shapes ──────────────────────────────────────────

export interface PostCommandRequest {
  type: CommandType;
  idempotencyKey: string;
  payload: CommandPayload;
}

export interface PostCommandResponse {
  commandId: string;
  status: 'accepted' | 'duplicate';
}

export interface GetStateResponse {
  state: SystemState;
}

export interface RegisterAgentRequest {
  agentId: string;
  name: string;
  trustLevel: TrustLevel;
  accessScopes: AccessScope[];
  apiKey: string;           // plain-text key — hashed by exchange, never stored raw
  webhookUrl?: string;
}
